import { Prisma, prisma } from "@tuti/db";
import { portalPostUrl } from "@tuti/jobs";
import { log } from "@tuti/shared";

import { openSlackToken, type SlackConfig, slackApi, slackConfig, slackEscape, SLACK_TRANSIENT, verifySlackRequest } from "@/lib/slack";
import { createPost, createPostAlong, MAX_POST_TITLE } from "@/server/operations/create";
import { authorize, OperationError } from "@/server/operations/define";
import { projectPortal } from "@/server/operations/read";
import { readBody } from "@/server/read-body";
import { upsertProjectUser } from "@/server/project-users";

/**
 * The Slack app's interactivity Request URL (docs/plan.md, Level with UserJot, Slack, SL2): the message shortcut "Send to
 * Tuti" opens a form (title, board, details), and its submission makes the post, as the message's author, linked to the
 * message (SlackThread). Every request is checked against the signing secret and its time, and acts only in the project
 * of the install of the workspace that sent it; only someone on that project's team (by the email Slack gives) may.
 */

/** A message action or this app's form: a few KB. */
const MAX_BYTES = 1024 * 1024;
const CALLBACK = "send_to_tuti";
const REFUSED = "Only the team on Tuti can send messages to it.";

type SlackUser = {
  id: string;
  team_id?: string;
  enterprise_user?: { enterprise_id?: string };
  real_name?: string;
  deleted?: boolean;
  is_bot?: boolean;
  is_restricted?: boolean;
  is_ultra_restricted?: boolean;
  is_stranger?: boolean;
  profile?: { email?: string; real_name?: string };
};
type Values = Record<string, Record<string, { value?: string | null; selected_option?: { value: string } | null }>>;
type Payload = {
  type: string;
  callback_id?: string;
  trigger_id?: string;
  response_url?: string;
  team?: { id: string } | null;
  enterprise?: { id: string } | null;
  user: { id: string };
  channel?: { id: string; name?: string };
  message?: { ts: string; thread_ts?: string; user?: string; text?: string };
  view?: { callback_id: string; private_metadata: string; state: { values: Values } };
};
/**
 * What the form carries from the message to its submission (Slack keeps it, so nobody can change it on the way).
 * `privateChannel`: the bot posts status updates there only once it's added (optional: forms opened before it lack it).
 */
type Origin = { project: string; channel: string; ts: string; thread: string; author: string | null; privateChannel?: boolean };
/** Said with "Posted" from a private channel: the bot can't post its status updates there until it's added. */
const ADD_THE_APP = "Add the Tuti app to this conversation to get status updates in the thread.";

/**
 * A private channel, as an action's payload shows it: Slack names it privategroup there (as in slash commands), or its id
 * starts with G (an older one). Not a DM (directmessage, D…), where no app can be added, nor a group DM (mpdm-…): nothing
 * is said there.
 */
const privateChannel = ({ id, name = "" }: { id: string; name?: string }) => !name.startsWith("mpdm-") && (name === "privategroup" || id.startsWith("G"));
const UNANSWERED = "Slack didn't answer. Try again.";
const MOVED = "Slack was moved to another project since this form opened. Nothing was posted.";

/** Slack failing to answer users.info for now (an outage, internal_error, a timeout…): nothing is decided on it. */
class SlackUnanswered extends Error {}

export async function POST(request: Request) {
  const slack = slackConfig();
  if (!slack) {
    return new Response(null, { status: 404 });
  }
  const bytes = await readBody(request, MAX_BYTES);
  if (!bytes) {
    return Response.json({ error: "Too large" }, { status: 413 });
  }
  const raw = bytes.toString("utf8");
  if (!verifySlackRequest(slack.signingSecret, request.headers, raw)) {
    return Response.json({ error: "Bad signature" }, { status: 401 });
  }
  let payload: Payload;
  try {
    payload = JSON.parse(new URLSearchParams(raw).get("payload") ?? "") as Payload;
  } catch {
    return Response.json({ error: "No payload" }, { status: 400 });
  }
  const installation = await installationOf(payload);
  // Not this server's (removed, or moved to another project's install): Slack says it failed.
  if (!installation) {
    return new Response(null, { status: 404 });
  }
  // The workspace and organisation the request came from, and the install's: anyone else is from a shared channel's other organisation.
  const home = new Set([payload.team?.id, payload.enterprise?.id, installation.teamId].filter((id): id is string => Boolean(id)));
  const install = { ...installation, token: openSlackToken(installation.botToken), home };
  if (payload.type === "message_action" && payload.callback_id === CALLBACK) {
    return openForm(slack, install, payload);
  }
  if (payload.type === "view_submission" && payload.view?.callback_id === CALLBACK) {
    return submit(slack, install, payload);
  }
  return new Response(null, { status: 200 });
}

type Install = { projectId: string; teamId: string; token: string; home: Set<string> };

/** Someone from a shared channel's other organisation (Slack Connect): their address is their organisation's word, not this workspace's. */
const outsider = (install: Install, user: SlackUser) =>
  Boolean(user.is_stranger) || !(install.home.has(user.team_id ?? "") || install.home.has(user.enterprise_user?.enterprise_id ?? ""));

/**
 * The install a request belongs to: its workspace's (`team_id`), else its organisation's (`enterprise_id`) for an
 * organisation-wide install. A workspace's own install wins over an organisation-wide one covering it on another project:
 * the workspace's admins chose it for themselves.
 */
async function installationOf(payload: Payload) {
  const ids = [payload.team?.id, payload.enterprise?.id].filter((id): id is string => Boolean(id));
  const rows = await prisma.slackInstallation.findMany({ where: { teamId: { in: ids }, botToken: { not: null } }, select: { projectId: true, teamId: true, botToken: true } });
  const row = rows.find((r) => r.teamId === payload.team?.id) ?? rows[0];
  return row ? { projectId: row.projectId, teamId: row.teamId!, botToken: row.botToken! } : null;
}


/**
 * Someone, as Slack says: null when Slack won't say (user_not_found, user_not_visible, account_inactive…, and asking again
 * won't change it). A failure that passes (an HTTP error, a timeout, TRANSIENT) throws SlackUnanswered.
 */
const userInfo = async (slack: SlackConfig, install: Install, user: string) => {
  const answer = await slackApi<{ user?: SlackUser }>(slack, "users.info", { user }, install.token).catch((error: unknown) => {
    throw new SlackUnanswered(String(error));
  });
  if (answer.ok && answer.user) {
    return answer.user;
  }
  if (SLACK_TRANSIENT.has(answer.error ?? "")) {
    throw new SlackUnanswered(answer.error);
  }
  return null;
};

/** The project's team member whose address it is: verified, or the one the project's invite was sent to (as imports match admins). */
async function memberByEmail(projectId: string, email: string) {
  const [member] = await prisma.$queryRaw<{ userId: string }[]>`
    SELECT m."userId" FROM team_member m JOIN "user" u ON u.id = m."userId"
    WHERE m."projectId" = ${projectId} AND lower(u.email) = ${email}
      AND (u."emailVerified" OR EXISTS (SELECT 1 FROM invitation i WHERE i."projectId" = m."projectId" AND i."acceptedById" = u.id AND lower(i.email) = ${email}))
    LIMIT 1`;
  return member?.userId ?? null;
}

/**
 * The team member the Slack user running the action is (by the email Slack gives, `user` as users.info has them), or
 * null: someone Slack won't say about, a guest, someone from a shared channel's other organisation, or nobody on the team.
 */
async function teammate(install: Install, user: SlackUser | null) {
  const email = user?.profile?.email?.trim().toLowerCase();
  if (!user || !email || user.deleted || user.is_bot || user.is_restricted || user.is_ultra_restricted || outsider(install, user)) {
    return null;
  }
  return memberByEmail(install.projectId, email);
}

/**
 * Who the message's author is here: the team member, or the project's user, with their Slack email; else a person of the
 * project's for their Slack account (as imports make), with their name and email. A message without one, or a bot's, is
 * the teammate's. A guest's, a deactivated account's or an outsider's address matches nobody: their own Slack person.
 */
async function authorOf(install: Install, slackUserId: string | null, user: SlackUser | null, teammateId: string) {
  if (!slackUserId) {
    return teammateId;
  }
  // One Slack won't say anything about is still someone: a person of the project's for their Slack account.
  if (!user) {
    return upsertProjectUser(install.projectId, `slack:${install.teamId}:${slackUserId}`, {});
  }
  if (user.is_bot) {
    return teammateId;
  }
  const trusted = !(user.deleted || user.is_restricted || user.is_ultra_restricted || outsider(install, user));
  const email = (trusted && user.profile?.email?.trim().toLowerCase()) || null;
  if (email) {
    const member = await memberByEmail(install.projectId, email);
    if (member) {
      return member;
    }
    // Never one an import made of a lead: their address is unproven.
    const [known] = await prisma.$queryRaw<{ userId: string }[]>`
      SELECT "userId" FROM sso_identity s WHERE "projectId" = ${install.projectId} AND email = ${email}
        AND NOT EXISTS (SELECT 1 FROM imported_record r WHERE r."projectId" = s."projectId" AND r.kind = 'lead' AND r."localId" = s."userId")
      ORDER BY "createdAt" ASC LIMIT 1`;
    if (known) {
      return known.userId;
    }
  }
  const name = (user.real_name || user.profile?.real_name || "").trim().slice(0, 100) || undefined;
  return upsertProjectUser(install.projectId, `slack:${install.teamId}:${slackUserId}`, { name, ...(email && { email }) });
}

/**
 * Where Slack's response URLs live (or, in tests, the fake's): anywhere else gets nothing from us. The address is built
 * on our own origin, taking only the path from the request, so the request can never choose where it goes.
 */
function slackResponseUrl(slack: SlackConfig, url: string | undefined) {
  const parsed = URL.canParse(url ?? "") ? new URL(url!) : null;
  if (!parsed) {
    return null;
  }
  const origin = parsed.protocol === "https:" && parsed.host === "hooks.slack.com" ? "https://hooks.slack.com" : parsed.origin === new URL(slack.url).origin ? new URL(slack.url).origin : null;
  return origin ? `${origin}${parsed.pathname}${parsed.search}` : null;
}

/** Tells the person who ran the action, and only them, in Slack. */
async function replyPrivately(slack: SlackConfig, payload: Payload, text: string) {
  const url = slackResponseUrl(slack, payload.response_url);
  if (!url) {
    log.warn("A Slack request's response URL isn't Slack's: no reply sent");
    return;
  }
  await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ response_type: "ephemeral", text }),
    signal: AbortSignal.timeout(10_000),
  }).catch((error: unknown) => log.warn("Replying in Slack failed", { error: String(error) }));
}

const plain = (text: string) => ({ type: "plain_text", text });


/** The post made from a message already, as a mrkdwn link, or null. */
async function postFrom(projectId: string, channel: string, ts: string) {
  const thread = await prisma.slackThread.findUnique({
    where: { projectId_channelId_messageTs: { projectId, channelId: channel, messageTs: ts } },
    select: { post: { select: { title: true, number: true, board: { select: { slug: true } } } } },
  });
  return thread ? `<${portalPostUrl(await projectPortal(projectId), thread.post)}|${slackEscape(thread.post.title)}>` : null;
}

/**
 * A message's text as people read it: Slack's escapes undone, links as their label (or address), and mentions as the
 * label Slack gives with them ("someone" without one: no lookups, so the form opens well inside the trigger's 3 s).
 * Each pattern is bounded, and the text capped first (the form keeps 3,000 characters), so matching stays linear.
 */
function readable(text: string) {
  return text
    .slice(0, 4000)
    .replace(/<@[A-Z0-9]{1,30}(?:\|([^<>|]{0,200}))?>/g, (_, label?: string) => `@${label || "someone"}`)
    // A channel's label reads as #name; a date's or a group's (<!date^…|Dec 4>, <!subteam^…|@team>) as Slack labels it.
    .replace(/<#[^<>|]{1,200}(?:\|([^<>|]{0,200}))?>/g, (_, label?: string) => (label?.startsWith("#") ? label : `#${label || "channel"}`))
    .replace(/<!subteam\^[^<>|]{1,200}(?:\|([^<>|]{0,200}))?>/g, (_, label?: string) => (label?.startsWith("@") ? label : `@${label || "team"}`))
    .replace(/<!(here|channel|everyone)(?:\|[^<>|]{0,200})?>/g, "@$1")
    .replace(/<![^<>|]{0,200}\|([^<>|]{0,200})>/g, "$1")
    .replace(/<([^<>|]{1,2000})\|([^<>|]{1,500})>/g, "$2")
    .replace(/<([^<>|]{1,2000})>/g, "$1")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

/** "Send to Tuti" on a message: the form, for a teammate; anyone else is told they can't. */
async function openForm(slack: SlackConfig, install: Install, payload: Payload) {
  const { message, channel, trigger_id: trigger } = payload;
  if (!message || !channel || !trigger) {
    return new Response(null, { status: 200 });
  }
  // One Slack call and two reads, side by side: views.open must come within the trigger's 3 s.
  const [member, made, boards] = await Promise.all([
    userInfo(slack, install, payload.user.id).then((user) => teammate(install, user)).catch((error: unknown) => {
      if (error instanceof SlackUnanswered) {
        return UNANSWERED;
      }
      throw error;
    }),
    postFrom(install.projectId, channel.id, message.ts),
    prisma.board.findMany({ where: { projectId: install.projectId }, orderBy: { createdAt: "asc" }, select: { slug: true, name: true }, take: 100 }),
  ]);
  if (!member || member === UNANSWERED) {
    await replyPrivately(slack, payload, member === UNANSWERED ? UNANSWERED : REFUSED);
    return new Response(null, { status: 200 });
  }
  // Feedback switched off (operations/products.ts): said before the form, not after it's filled in; nor a link to an off post.
  try {
    await authorize(createPost, { actor: { kind: "user", userId: member }, projectId: install.projectId });
  } catch (error) {
    if (error instanceof OperationError) {
      await replyPrivately(slack, payload, error.message);
      return new Response(null, { status: 200 });
    }
    throw error;
  }
  if (made) {
    await replyPrivately(slack, payload, `Already on Tuti: ${made}`);
    return new Response(null, { status: 200 });
  }
  const options = boards.map((board) => ({ text: plain(board.name.slice(0, 75)), value: board.slug }));
  const text = readable(message.text ?? "");
  const title = text.split("\n").find((line) => line.trim())?.trim().slice(0, MAX_POST_TITLE);
  const origin: Origin = { project: install.projectId, channel: channel.id, ts: message.ts, thread: message.thread_ts ?? message.ts, author: message.user ?? null, privateChannel: privateChannel(channel) };
  const view = {
    type: "modal",
    callback_id: CALLBACK,
    private_metadata: JSON.stringify(origin),
    title: plain("Send to Tuti"),
    submit: plain("Post"),
    close: plain("Cancel"),
    blocks: [
      { type: "input", block_id: "title", label: plain("Title"), element: { type: "plain_text_input", action_id: "title", max_length: MAX_POST_TITLE, ...(title && { initial_value: title }) } },
      { type: "input", block_id: "board", label: plain("Board"), element: { type: "static_select", action_id: "board", options, ...(options[0] && { initial_option: options[0] }) } },
      {
        type: "input",
        block_id: "details",
        optional: true,
        label: plain("Details"),
        element: { type: "plain_text_input", action_id: "details", multiline: true, ...(text && { initial_value: text.slice(0, 3000) }) },
      },
    ],
  };
  const opened = await slackApi(slack, "views.open", { trigger_id: trigger, view: JSON.stringify(view) }, install.token).catch((error: unknown) => ({ ok: false, error: String(error) }));
  if (!opened.ok) {
    // Said to them, or the shortcut would do nothing they can see.
    log.warn("Slack didn't open the Send to Tuti form", { error: opened.error });
    await replyPrivately(slack, payload, UNANSWERED);
  }
  return new Response(null, { status: 200 });
}

const fieldErrors = (errors: Record<string, string>) => Response.json({ response_action: "errors", errors });

/** The form's submission: the post on the picked board, as the message's author, once per message. */
async function submit(slack: SlackConfig, install: Install, payload: Payload) {
  const { state, private_metadata: metadata } = payload.view!;
  const { values } = state;
  const origin = JSON.parse(metadata) as Origin;
  const title = values.title?.title?.value?.trim() ?? "";
  const board = values.board?.board?.selected_option?.value ?? "";
  const details = values.details?.details?.value ?? "";
  if (title.length < 3) {
    return fieldErrors({ title: "Title is too short" });
  }
  // The workspace moved to another project (a Slack admin's install) while the form was open: not that project's post.
  if (origin.project !== install.projectId) {
    return said(MOVED);
  }
  try {
    return await post(slack, install, payload, origin, { title, board, details });
  } catch (error) {
    // The same form stays, with what was typed in it, to send again.
    if (error instanceof SlackUnanswered) {
      log.warn("Slack didn't answer users.info for Send to Tuti", { error: error.message });
      return fieldErrors({ title: UNANSWERED });
    }
    throw error;
  }
}

/** submit's work once the form is this project's: the teammate, the board and the author checked, then the post. */
async function post(slack: SlackConfig, install: Install, payload: Payload, origin: Origin, { title, board, details }: { title: string; board: string; details: string }) {
  // Who's sending it and who wrote it, asked side by side: the answer must come within Slack's 3 s.
  const [runner, author] = await Promise.all([userInfo(slack, install, payload.user.id), origin.author ? userInfo(slack, install, origin.author) : null]);
  const userId = await teammate(install, runner);
  if (!userId) {
    return fieldErrors({ title: REFUSED });
  }
  const { projectId } = install;
  // Before the author is made: nobody is made for a post that can't be.
  if (!(await prisma.board.findFirst({ where: { projectId, slug: board }, select: { id: true } }))) {
    return fieldErrors({ board: "Board not found" });
  }
  // Nor for one the teammate may not make (Feedback switched off, say): createPostAlong's own check, made first.
  try {
    await authorize(createPost, { actor: { kind: "user", userId }, projectId });
  } catch (error) {
    if (error instanceof OperationError) {
      return fieldErrors({ details: error.message });
    }
    throw error;
  }
  const writesAs = await authorOf(install, origin.author, author, userId);
  let url: string;
  try {
    ({ url } = await createPostAlong({ actor: { kind: "user", userId }, projectId, writesAs }, { board, title, body: details }, async (tx, postId) => {
      await tx.slackThread.create({ data: { projectId, postId, teamId: install.teamId, channelId: origin.channel, messageTs: origin.ts, threadTs: origin.thread } });
    }));
  } catch (error) {
    // Made already (Slack sent it again, or it was submitted twice): nothing more is made, and the form links to it.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      // Only this message's own post: any other clash is a real failure, not "already there".
      const made = await postFrom(projectId, origin.channel, origin.ts);
      if (made) {
        return said(`Already on Tuti: ${made}`);
      }
    }
    if (error instanceof OperationError) {
      return fieldErrors(error.status === 404 ? { board: error.message } : { details: error.message });
    }
    throw error;
  }
  // No Slack call once the post exists: the answer is this response. Slack doesn't resend a submission; one sent again
  // after a slow answer meets the once-per-message guard above and links to the post.
  return said(`Posted: <${url}|${slackEscape(title)}>${origin.privateChannel ? `\n${ADD_THE_APP}` : ""}`);
}

/** The form, done with: where its post is, or why there's none. */
const said = (text: string) =>
  Response.json({ response_action: "update", view: { type: "modal", title: plain("Send to Tuti"), close: plain("Done"), blocks: [{ type: "section", text: { type: "mrkdwn", text } }] } });
