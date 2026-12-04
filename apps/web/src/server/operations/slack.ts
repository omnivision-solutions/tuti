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
 * One project's Slack install at a time: adding (and an admin's move, which takes both projects', in order) and Remove,
 * so Remove never revokes a token a move just handed on, nor deletes an install that replaced the one it read.
 */
export async function lockSlackInstalls(tx: Prisma.TransactionClient, projectIds: string[]) {
  for (const id of [...new Set(projectIds)].sort()) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(50, hashtext(${id}))`;
  }
}

/** Another project took the workspace between the admin check and the move. */
class TakenMeanwhile extends Error {}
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

const RESULTS = ["connected", "taken", "unconfirmed", "expired"] as const;

/**
 * The OAuth callback's work (/api/slack/oauth): exchanges Slack's `code` for the bot's token and keeps it, sealed.
 * "expired": a state that isn't ours, is out of date, or isn't this project's or this person's; "unconfirmed": Slack
 * didn't give a token, or didn't answer whether the installer administers the workspace; "taken": the workspace is another project's and the installer isn't its admin or owner (that
 * project isn't named). A takeover leaves the other project only a note that Slack was disconnected.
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
    const holder = await prisma.slackInstallation.findUnique({ where: { teamId: workspace.id }, select: { projectId: true } });
    const takeover = holder !== null && holder.projectId !== projectId;
    if (takeover) {
      // Slack not answering isn't a "no": they can try again.
      const administers = await installerAdministers(slack, token, access.authed_user.id, organisation).catch((error: unknown) => {
        log.warn("Slack's users.info failed", { error: String(error) });
        return null;
      });
      if (administers === null) {
        return answer("unconfirmed");
      }
      if (!administers) {
        return answer("taken");
      }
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
        await lockSlackInstalls(tx, takeover ? [projectId, holder.projectId] : [projectId]);
        if (takeover) {
          // Only from the project that held it when the admin was checked: one that took it since keeps it (taken, below).
          const { count } = await tx.slackInstallation.updateMany({
            where: { teamId: workspace.id, projectId: holder.projectId },
            data: { teamId: null, enterpriseId: null, botToken: null, botUserId: null, disconnectedAt: new Date() },
          });
          if (count === 0) {
            throw new TakenMeanwhile();
          }
        }
        await tx.slackInstallation.upsert({ where: { projectId }, update: data, create: { ...data, projectId } });
      });
    } catch (error) {
      // Another project added the same workspace at the same moment (the unique team id), or took it since the check.
      if (error instanceof TakenMeanwhile || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) {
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
 * Settings → Integrations' Remove: the token is deleted, then revoked with Slack (best effort: one Slack doesn't revoke is
 * logged). An admin's move never revokes: the new project may hold the same token.
 */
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
    // The token read and deleted under the project's lock, so a move or reinstall can't land in between; revoked once
    // that's committed (no transaction held across Slack), only if this removed it.
    const token = await prisma.$transaction(async (tx) => {
      await lockSlackInstalls(tx, [projectId]);
      const installation = await tx.slackInstallation.findUnique({ where: { projectId }, select: { botToken: true } });
      if (!installation?.botToken) {
        return null;
      }
      const { count } = await tx.slackInstallation.deleteMany({ where: { projectId, botToken: installation.botToken } });
      return count === 1 ? installation.botToken : null;
    });
    if (!token) {
      throw new OperationError(409, "not_connected", "Slack isn't connected");
    }
    const slack = slackConfig();
    if (slack) {
      try {
        const { ok, error } = await slackApi(slack, "auth.revoke", {}, openSlackToken(token));
        if (!ok) {
          log.warn("Slack didn't revoke a removed install's token", { projectId, error });
        }
      } catch (error) {
        log.warn("Revoking a removed Slack install's token failed", { projectId, error: String(error) });
      }
    }
    return {};
  },
});
