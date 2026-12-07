import { Prisma, prisma } from "@tuti/db";
import { log } from "@tuti/shared";
import { z } from "zod";

import { appUrl } from "@/lib/hosts";
import { openSlackToken, SLACK_SCOPES, type SlackConfig, sealSlackToken, signSlackState, slackApi, slackConfig, verifySlackState } from "@/lib/slack";

import { teamMemberId } from "./conversations";
import { defineOperation, OperationError } from "./define";

/**
 * Slack on Settings → Integrations (docs/plan.md, Level with UserJot, Slack): adding it (the /api/slack routes) and
 * removing it, owners and admins only. One project per Slack workspace (or per organisation, for an organisation-wide
 * install): another project's install from it is refused, unless the person installing is that workspace's (or
 * organisation's) admin or owner, whose install moves it to their project.
 */

function config() {
  const slack = slackConfig();
  if (!slack) {
    throw new OperationError(503, "not_configured", "Slack isn't set up on this server");
  }
  return slack;
}

/**
 * One change at a time to a Slack workspace's install and to a project's: adding, an admin's move and Remove each take
 * the workspace's lock (its team id, or the organisation's for an organisation-wide install), then each project's they
 * change, sorted, always in that order so a move can't deadlock. Remove revokes inside it, so an install of that
 * workspace waits and can't be handed the token being revoked; adding checks its token with Slack inside it.
 */
export async function lockSlackInstalls(tx: Prisma.TransactionClient, workspaceId: string | null, projectIds: string[]) {
  if (workspaceId) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(51, hashtext(${workspaceId}))`;
  }
  for (const id of [...new Set(projectIds)].sort()) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(50, hashtext(${id}))`;
  }
}

/**
 * Held while waiting on the locks and through one Slack call (each times out after 10 s): adding and Remove are rare
 * admin actions, so holding a transaction across a bounded call is worth never handing on a revoked token.
 */
const LOCKED = { timeout: 30_000 };

/**
 * Another project took the workspace since the admin check (taken), Slack doesn't take the new token (unconfirmed), or
 * the project has Slack from another workspace already (otherWorkspace).
 */
class Refused extends Error {
  constructor(readonly result: "taken" | "unconfirmed" | "otherWorkspace") {
    super(result);
  }
}
const redirectUri = () => new URL("/api/slack/oauth", appUrl()).href;

/** "Add to Slack" (/api/slack/install): Slack's authorize page, with a state for this project and this person. */
export const connectSlack = defineOperation({
  name: "slack.connect",
  title: "Start adding Slack",
  summary: "Slack's authorize page for adding the Tuti app to a workspace, for this project: owners and admins.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "admin",
  errors: [503],
  input: z.object({}),
  output: z.object({ url: z.string() }),
  run: async ({ actor, projectId }) => {
    const slack = config();
    const { slug } = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } });
    const url = new URL(`${slack.url}/oauth/v2/authorize`);
    url.search = new URLSearchParams({ client_id: slack.clientId, scope: SLACK_SCOPES, redirect_uri: redirectUri(), state: signSlackState(slug, teamMemberId(actor)) }).toString();
    return { url: url.href };
  },
});

type OauthAccess = {
  access_token?: string;
  bot_user_id?: string;
  team?: { id: string; name: string } | null;
  enterprise?: { id: string; name: string } | null;
  is_enterprise_install?: boolean;
  authed_user?: { id: string };
};
type UsersInfo = { user?: { is_admin?: boolean; is_owner?: boolean; enterprise_user?: { is_admin?: boolean; is_owner?: boolean } } };

/** Whether Slack says the person who installed administers the workspace (or, for an organisation-wide install, the organisation), asked with the new install's token. */
async function installerAdministers(slack: SlackConfig, token: string, userId: string, organisation: boolean) {
  const { ok, error, user } = await slackApi<UsersInfo>(slack, "users.info", { user: userId }, token);
  const roles = organisation ? user?.enterprise_user : user;
  // A "no" only once Slack gave the person's roles: a refusal (internal_error, missing_scope…) can't say.
  if (!ok || !roles) {
    throw new Error(`Slack answered users.info with ${error ?? "no roles"}`);
  }
  return Boolean(roles.is_admin || roles.is_owner);
}

const RESULTS = ["connected", "taken", "unconfirmed", "expired", "otherWorkspace"] as const;

/**
 * The OAuth callback's work (/api/slack/oauth): exchanges Slack's `code` for the bot's token and keeps it, sealed.
 * "expired": a state that isn't ours, is out of date, or isn't this project's or this person's; "unconfirmed": Slack
 * didn't give a token, or didn't answer whether the installer administers the workspace; "taken": the workspace is another project's and the installer isn't its admin or owner (that
 * project isn't named); "otherWorkspace": the project has Slack from another workspace, to remove first (a stale tab or
 * a second admin: nothing of it is replaced unrevoked). A takeover leaves the other project only a note that Slack was
 * disconnected.
 */
export const finishSlack = defineOperation({
  name: "slack.finish",
  title: "Finish adding Slack",
  summary: "Keep the Slack install Slack's authorization returned, for this project: owners and admins.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  errors: [503],
  input: z.object({ state: z.string().max(2000), code: z.string().max(500).optional() }),
  output: z.object({ result: z.enum(RESULTS) }),
  run: async ({ actor, projectId }, { state, code }) => {
    const answer = (result: (typeof RESULTS)[number]) => ({ result });
    const [slug, startedBy] = verifySlackState(state) ?? [];
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } });
    if (slug !== project.slug || startedBy !== teamMemberId(actor)) {
      return answer("expired");
    }
    const slack = config();
    const access = code
      ? await slackApi<OauthAccess>(slack, "oauth.v2.access", { client_id: slack.clientId, client_secret: slack.clientSecret, code, redirect_uri: redirectUri() }).catch(
          (error: unknown) => (log.warn("Slack's OAuth exchange failed", { error: String(error) }), null),
        )
      : null;
    const organisation = Boolean(access?.is_enterprise_install);
    const workspace = organisation ? access?.enterprise : access?.team;
    if (!access?.ok || !access.access_token || !workspace || !access.authed_user) {
      return answer("unconfirmed");
    }
    const token = access.access_token;
    // A workspace another project holds moves only for a Slack admin, asked first (outside the lock: it's Slack's say);
    // who holds it is read again under the lock.
    const before = await prisma.slackInstallation.findUnique({ where: { teamId: workspace.id }, select: { projectId: true } });
    let administers = false;
    if (before !== null && before.projectId !== projectId) {
      // Slack not answering isn't a "no": they can try again.
      const answered = await installerAdministers(slack, token, access.authed_user.id, organisation).catch((error: unknown) => {
        log.warn("Slack's users.info failed", { error: String(error) });
        return null;
      });
      if (answered === null) {
        return answer("unconfirmed");
      }
      if (!answered) {
        return answer("taken");
      }
      administers = true;
    }
    const data = {
      teamId: workspace.id,
      teamName: workspace.name,
      enterpriseId: access.enterprise?.id ?? null,
      enterpriseInstall: organisation,
      botToken: sealSlackToken(token),
      botUserId: access.bot_user_id ?? null,
      disconnectedAt: null,
    };
    try {
      await prisma.$transaction(async (tx) => {
        const seen = await tx.slackInstallation.findUnique({ where: { teamId: workspace.id }, select: { projectId: true } });
        await lockSlackInstalls(tx, workspace.id, seen && seen.projectId !== projectId ? [projectId, seen.projectId] : [projectId]);
        // Under the lock: who holds it now (a Remove may have freed it, another project taken it meanwhile).
        const holder = await tx.slackInstallation.findUnique({ where: { teamId: workspace.id }, select: { projectId: true } });
        const takeover = holder !== null && holder.projectId !== projectId;
        if (takeover && (!administers || holder.projectId !== seen?.projectId)) {
          throw new Refused("taken");
        }
        // Connected from another workspace already: refused, to remove that first. The new token goes unused, so it's
        // revoked here, under this workspace's lock, unless a project holds this workspace (Slack may hand them the same
        // token).
        const own = await tx.slackInstallation.findUnique({ where: { projectId }, select: { teamId: true, botToken: true } });
        if (own?.botToken && own.teamId !== workspace.id) {
          if (holder === null) {
            await slackApi(slack, "auth.revoke", {}, token).catch((error: unknown) =>
              log.warn("Revoking an unused Slack token failed", { projectId, error: String(error) }),
            );
          }
          throw new Refused("otherWorkspace");
        }
        // Whether Slack still takes the token: one a Remove of this workspace revoked while this waited doesn't.
        const { ok } = await slackApi(slack, "auth.test", {}, token).catch(() => ({ ok: false }));
        if (!ok) {
          throw new Refused("unconfirmed");
        }
        if (takeover) {
          await tx.slackInstallation.update({
            where: { teamId: workspace.id },
            data: { teamId: null, enterpriseId: null, botToken: null, botUserId: null, disconnectedAt: new Date() },
          });
        }
        await tx.slackInstallation.upsert({ where: { projectId }, update: data, create: { ...data, projectId } });
      }, LOCKED);
    } catch (error) {
      if (error instanceof Refused) {
        return answer(error.result);
      }
      // Another project added the same workspace at the same moment (the unique team id).
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return answer("taken");
      }
      throw error;
    }
    return answer("connected");
  },
});

/** Settings → Integrations' Slack card: the workspace connected (null: none), and whether an admin moved it to another project. */
export const getSlackStatus = defineOperation({
  name: "slack.status",
  title: "Get the Slack connection",
  summary: "Settings → Integrations: the Slack workspace connected, and whether a Slack admin moved it to another project.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "admin",
  input: z.object({}),
  output: z.object({ workspace: z.string().nullable(), disconnected: z.boolean() }),
  run: async ({ projectId }) => {
    const installation = await prisma.slackInstallation.findUnique({ where: { projectId }, select: { teamName: true, botToken: true, disconnectedAt: true } });
    const connected = Boolean(installation?.botToken);
    return { workspace: connected ? installation!.teamName : null, disconnected: !connected && Boolean(installation?.disconnectedAt) };
  },
});

/**
 * Settings → Integrations' Remove: the token is revoked with Slack (best effort: one Slack doesn't revoke is logged) and
 * deleted. An admin's move never revokes: the new project may hold the same token.
 */
/**
 * A deleted project's Slack token, revoked with Slack as Remove does, under its workspace's lock; not if another project
 * holds that workspace now (Slack may have handed it the same token).
 */
export async function revokeDeletedProjectSlack(teamId: string, botToken: string) {
  const slack = slackConfig();
  if (!slack) {
    return;
  }
  await prisma.$transaction(async (tx) => {
    await lockSlackInstalls(tx, teamId, []);
    if (await tx.slackInstallation.findUnique({ where: { teamId }, select: { projectId: true } })) {
      return;
    }
    const { ok, error } = await slackApi(slack, "auth.revoke", {}, openSlackToken(botToken));
    if (!ok) {
      log.warn("Slack didn't revoke a deleted project's token", { error });
    }
  }, LOCKED);
}

export const removeSlack = defineOperation({
  name: "slack.remove",
  title: "Remove Slack",
  summary: "Remove Slack from the project: its token is revoked and deleted, and the workspace is free for other projects.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  input: z.object({}),
  output: z.object({}),
  run: async ({ projectId }) => {
    const slack = slackConfig();
    // Under the workspace's and the project's lock: the token read, revoked with Slack, and its row deleted (revoked or
    // not), so an install of that workspace waits until it's revoked and is never handed the token being revoked. A move
    // or reinstall that landed first leaves nothing of this to remove.
    const removed = await prisma.$transaction(async (tx) => {
      const found = await tx.slackInstallation.findUnique({ where: { projectId }, select: { teamId: true } });
      await lockSlackInstalls(tx, found?.teamId ?? null, [projectId]);
      const installation = await tx.slackInstallation.findUnique({ where: { projectId }, select: { teamId: true, botToken: true } });
      // Gone, moved, or now another workspace's (whose lock this doesn't hold): not this Remove's to do.
      if (!installation?.botToken || installation.teamId !== found?.teamId) {
        return 0;
      }
      if (slack) {
        try {
          const { ok, error } = await slackApi(slack, "auth.revoke", {}, openSlackToken(installation.botToken));
          if (!ok) {
            log.warn("Slack didn't revoke a removed install's token", { projectId, error });
          }
        } catch (error) {
          log.warn("Revoking a removed Slack install's token failed", { projectId, error: String(error) });
        }
      }
      return (await tx.slackInstallation.deleteMany({ where: { projectId, botToken: installation.botToken } })).count;
    }, LOCKED);
    if (removed === 0) {
      throw new OperationError(409, "not_connected", "Slack isn't connected");
    }
    return {};
  },
});
