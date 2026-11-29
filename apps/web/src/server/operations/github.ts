import { prisma } from "@tuti/db";
import { includeRepositories, inInstallation, listedRepositories, syncRepositories } from "@tuti/jobs";
import { z } from "zod";

import { repositoryRows } from "@/lib/github-repository-rows";

import { accountsFromCookie } from "../github-connect";
import { actingUserId, defineOperation, OperationError } from "./define";

/** The project's GitHub repositories (docs/plan.md, API reference in Docs, A11), for what reads from them. */

export const listGithubRepositories = defineOperation({
  name: "githubRepositories.list",
  title: "List GitHub repositories",
  summary:
    "List the GitHub repositories the project added (Settings › Integrations › GitHub), by name. Empty when GitHub isn't connected.",
  method: "GET",
  path: "/github/repositories",
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z
    .object({
      repositories: z
        .array(
          z.object({
            id: z
              .number()
              .int()
              .describe("GitHub's id for the repository, which stays when it's renamed or moved: apiReferences.create's `github.repoId`")
              .meta({ examples: [123456789] }),
            fullName: z.string().describe("Its owner/name, as last heard from GitHub").meta({ examples: ["acme/api"] }),
          }),
        )
        .describe("The repositories, by name"),
    })
    .describe("The project's GitHub repositories"),
  run: async ({ projectId }) => ({
    repositories: (
      await prisma.githubRepository.findMany({ where: { connection: { projectId } }, orderBy: { fullName: "asc" }, select: { repoId: true, fullName: true } })
    ).map(({ repoId, fullName }) => ({ id: repoId, fullName })),
  }),
});

const NOT_CONNECTED = () => new OperationError(409, "not_connected", "GitHub isn't connected");

/** Internal: Settings → Integrations → GitHub's Disconnect (the App stays installed on GitHub until removed there). */
export const disconnectGithub = defineOperation({
  name: "github.disconnect",
  title: "Disconnect GitHub",
  summary: "Disconnect GitHub from the project: its pull requests and releases stop reaching it, and its repositories are free for other projects.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  input: z.object({}),
  output: z.object({}),
  run: async ({ projectId }) => {
    const { count } = await prisma.githubInstallation.deleteMany({ where: { projectId } });
    if (count === 0) {
      throw NOT_CONNECTED();
    }
    return {};
  },
});

/**
 * Internal: Settings → Integrations → GitHub's Add and Remove: a repository the project's merged pull requests come
 * from. Only repositories listed in its connection (those the person who connected can access on GitHub) can be added,
 * and only one project includes each.
 */
export const setGithubRepository = defineOperation({
  name: "github.setRepository",
  title: "Add or remove a GitHub repository",
  summary: "Add one of the connection's listed repositories to the project, or remove one.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  input: z.object({ repoId: z.number({ error: "Unknown repository" }).int({ error: "Unknown repository" }), included: z.boolean() }),
  output: z.object({}),
  run: async ({ projectId }, { repoId, included }) => {
    const connection = await prisma.githubInstallation.findUnique({ where: { projectId }, select: { id: true, installationId: true, repositories: true } });
    if (!connection) {
      throw NOT_CONNECTED();
    }
    if (!included) {
      await prisma.githubRepository.deleteMany({ where: { connectionId: connection.id, repoId } });
      return {};
    }
    const repo = listedRepositories(connection.repositories).find((r) => r.id === repoId);
    if (!repo) {
      throw new OperationError(409, "not_listed", "Reconnect to update the list: that repository isn't one this project can include");
    }
    await prisma.githubRepository.createMany({ data: { connectionId: connection.id, repoId, fullName: repo.fullName }, skipDuplicates: true });
    const holder = await prisma.githubRepository.findUnique({ where: { repoId }, select: { connectionId: true, connection: { select: { installationId: true } } } });
    if (holder?.connectionId !== connection.id) {
      // Held from another installation: it was there once, and may have moved here since. The list may be older than a
      // move, so only GitHub's word now takes it from that project.
      let moved = false;
      if (holder && holder.connection.installationId !== connection.installationId) {
        try {
          moved = await inInstallation(connection.installationId, repoId);
        } catch {
          throw new OperationError(503, "github_unavailable", `GitHub couldn't say where ${repo.fullName} is now. Try again in a moment.`);
        }
      }
      if (!moved) {
        throw new OperationError(409, "elsewhere", `${repo.fullName} is in another project`);
      }
      await includeRepositories(connection.id, connection.installationId, [repo], { takeOver: true });
      const now = await prisma.githubRepository.findUnique({ where: { repoId }, select: { connectionId: true } });
      if (now?.connectionId !== connection.id) {
        throw new OperationError(409, "elsewhere", `${repo.fullName} is in another project`);
      }
    }
    return {};
  },
});

/**
 * Internal: Settings → Integrations → GitHub's Refresh list: the listed repositories the Tuti App can still see on the
 * account, from GitHub now (with the App's own access), so the list only loses repositories or renames them
 * (Reconnect lists new ones). The project's repositories GitHub no longer has leave it.
 */
export const refreshGithubRepositories = defineOperation({
  name: "github.refreshRepositories",
  title: "Refresh the GitHub repositories",
  summary: "Read the connection's repositories from GitHub again; how many are listed now.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  input: z.object({}),
  output: z.object({ count: z.number().int() }),
  run: async ({ projectId }) => {
    const connection = await prisma.githubInstallation.findUnique({ where: { projectId }, select: { id: true, installationId: true } });
    if (!connection) {
      throw NOT_CONNECTED();
    }
    try {
      return { count: (await syncRepositories(connection.id, connection.installationId)).length };
    } catch {
      throw new OperationError(503, "github_unavailable", "GitHub didn't answer. Try again in a moment.");
    }
  },
});

/** "Connect GitHub" or "Switch account" brought back the accounts the person has the App on, in a signed cookie (its value, `accounts`). */
const accountsInput = z.object({ accounts: z.string().max(10_000).optional() });
const accountsOutput = z.array(z.object({ id: z.number(), account: z.object({ login: z.string(), type: z.string() }) }));

/** Internal: Settings → Integrations: GitHub's connection (its account) or none, whether Autopilot reads pull requests, and the accounts to pick from. */
export const getIntegrationsSettings = defineOperation({
  name: "settings.integrations",
  title: "Get the integrations",
  summary: "Settings → Integrations: GitHub's connected account, whether Autopilot reads pull requests, and the accounts brought back to pick from.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "admin",
  input: accountsInput,
  output: z.object({ github: z.object({ accountLogin: z.string() }).nullable(), analyseCodeChanges: z.boolean(), accounts: accountsOutput }),
  run: async ({ projectId }, { accounts }) => {
    const [github, { analyseCodeChanges }] = await Promise.all([
      prisma.githubInstallation.findUnique({ where: { projectId }, select: { accountLogin: true } }),
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { analyseCodeChanges: true } }),
    ]);
    return { github, analyseCodeChanges, accounts: accounts === undefined ? [] : accountsFromCookie(accounts, projectId) };
  },
});

/**
 * Internal: Settings → Integrations → GitHub: the connection (null when there's none), its repositories (the list,
 * and the project's own even if it isn't on it, as it was added), which another project includes (named only to people
 * on its team), and the other accounts brought back by "Switch account".
 */
export const getGithubSettings = defineOperation({
  name: "settings.github",
  title: "Get the GitHub connection",
  summary: "Settings → Integrations → GitHub: the connection, its repositories (each one's project, if another includes it), and the other accounts to switch to.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "admin",
  input: accountsInput,
  output: z.object({
    connection: z.object({ installationId: z.number(), accountLogin: z.string(), accountType: z.string(), createdAt: z.string() }).nullable(),
    repositories: z.array(z.object({ id: z.number(), fullName: z.string(), included: z.boolean(), elsewhere: z.string().nullable() })),
    accounts: accountsOutput.nullable(),
  }),
  run: async ({ actor, projectId }, { accounts }) => {
    const installation = await prisma.githubInstallation.findUnique({
      where: { projectId },
      select: { id: true, installationId: true, accountLogin: true, accountType: true, repositories: true, createdAt: true, included: { select: { repoId: true, fullName: true } } },
    });
    if (!installation) {
      return { connection: null, repositories: [], accounts: null };
    }
    const listed = listedRepositories(installation.repositories);
    const repositories = [
      ...listed,
      ...installation.included.filter((row) => !listed.some((repo) => repo.id === row.repoId)).map((row) => ({ id: row.repoId, fullName: row.fullName })),
    ];
    const viewerId = actingUserId(actor);
    const elsewhere = await prisma.githubRepository.findMany({
      where: { repoId: { in: repositories.map((repo) => repo.id) }, connectionId: { not: installation.id } },
      select: { repoId: true, connection: { select: { installationId: true, project: { select: { name: true, team: { where: { userId: viewerId }, select: { userId: true } } } } } } },
    });
    return {
      connection: { installationId: installation.installationId, accountLogin: installation.accountLogin, accountType: installation.accountType, createdAt: installation.createdAt },
      repositories: repositoryRows(
        repositories,
        installation.included.map((row) => row.repoId),
        elsewhere.map((row) => ({
          repoId: row.repoId,
          installationId: row.connection.installationId,
          // Another project's name shows only to people on its team.
          project: row.connection.project.team.length > 0 ? row.connection.project.name : "another project",
        })),
        installation.installationId,
      ),
      accounts: accounts === undefined ? null : accountsFromCookie(accounts, projectId).filter((account) => account.id !== installation.installationId),
    };
  },
});
