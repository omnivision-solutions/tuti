import { prisma } from "@tuti/db";
import { historySince, visibleConversations } from "@tuti/jobs";
import { aiEnabled, config, creditsEnabled, decide, decisionsAvailable, log, type Meter, providerDidNotAnswer } from "@tuti/shared";
import { after } from "next/server";

import { AI_TURN_DUE_MS, runAiTurn } from "./ai-turn";
import { settleHold } from "./inbox-path";

/**
 * The spam filter's model checks (docs/plan.md, Inbox automation, "The spam filter", checks 6 and 7): a new conversation
 * no free check decided (server/spam.ts) is held (`spamHeldAt`), and once the request has answered the decision model is
 * asked whether it's spam (at least SPAM_AT is; anything less is released, the chat model never asked). Spam is filed
 * with its reason; the rest is released to the inbox with the notices a new conversation gets (server/inbox-path.ts,
 * settleHold).
 *
 * It fails open and costs the project nothing: a model down (asked again a few times within the hold), the day's cap
 * reached (`spam.requestsPerDay`, the config file) or a crash releases it, at the latest when the inbox-due job finds it held for 2 minutes. The requests are
 * recorded (`spam`), never charged.
 */

/** How much of the message the models read, and of each example. */
export const MESSAGE_CHARS = 2000;
export const EXAMPLE_CHARS = 500;
/** The latest conversations marked each way the models read as examples. */
export const EXAMPLES = 10;
/** The decision model's band: at least this is spam, anything under it is released (the private evaluation set showed it). */
export const SPAM_AT = 0.85;
/** The longest a conversation is held for the models: the inbox-due job releases it then, judged or not. */
export const SPAM_HOLD_MS = 2 * 60_000;
/**
 * A held conversation's check asks again after these waits while the provider doesn't answer (a 429 "Model busy", a
 * 5xx, a timeout), before it fails open: only where the wait and the request after it end before the hold does.
 */
export const SPAM_RETRY_WAITS_MS = [5_000, 15_000, 30_000];
/** The longest a check's request may take. */
export const SPAM_ASK_MS = 30_000;
/** The AI's turns the inbox-due job runs in a minute. */
const AI_TURNS_AT_ONCE = 3;
/** The team's guidance for the models (Settings → Spam filter). */
export const MAX_SPAM_GUIDANCE = 500;

/**
 * The decision model this server asks (check 6), or null: none (`off`, no Decisions API, no AI) or a cap of 0. The
 * config's `spam.chat.model` is read by nothing now: the private evaluation set showed only the decision model fit to file.
 */
export function spamModel(): string | null {
  const { spam } = config();
  return spam.requestsPerDay > 0 && aiEnabled() && decisionsAvailable() && spam.decisions.model !== "off" ? spam.decisions.model : null;
}

/** Whether a new conversation no free check decided is held for the model here (`spamHeldAt`, `pathDueAt`). */
export const spamModelsOn = () => spamModel() !== null;

/** A conversation the team marked, as the models read it. */
type Example = { subject: string; text: string };

/** What the models read of a new conversation. */
export type SpamInput = {
  sender: string | null;
  name: string | null;
  subject: string;
  text: string;
  /** What gives mail away: see spamSignals. */
  signals: string[];
  /** The team's own words (Settings → Spam filter). */
  guidance: string;
  /** The first messages of the latest conversations the team marked each way. */
  examples: { spam: Example[]; notSpam: Example[] };
};

/** Brands a display name passes for most often. */
const BRANDS = `facebook meta instagram whatsapp google gmail youtube apple icloud microsoft outlook office365 paypal amazon netflix
  linkedin tiktok twitter dhl fedex ups usps stripe shopify`.split(/\s+/);
/** Link shorteners, which hide where a link goes. */
const SHORTENERS = new Set("bit.ly tinyurl.com t.co goo.gl ow.ly is.gd buff.ly rebrand.ly cutt.ly shorturl.at rb.gy t.ly tiny.cc s.id lnkd.in".split(" "));

/**
 * What gives mail away, in words for the models: a display name passing for a brand its address isn't at, links through
 * a link shortener, a Reply-To that isn't the sender. Hints, never a verdict on their own.
 */
export function spamSignals({ name, sender, text, replyTo }: { name: string | null; sender: string | null; text: string; replyTo?: string | null }): string[] {
  const signals: string[] = [];
  const domain = sender?.slice(sender.lastIndexOf("@") + 1) ?? "";
  const words = name?.toLowerCase().split(/[^\p{L}\p{N}]+/u) ?? [];
  const brand = BRANDS.find((b) => words.includes(b) && !domain.split(".").includes(b));
  if (brand && name) {
    signals.push(`The display name “${name}” names ${brand}, but the address isn't at ${brand}'s domain`);
  }
  const shortened = [...text.matchAll(/(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)\/\S/gi)].map((m) => m[1]!.toLowerCase()).find((host) => SHORTENERS.has(host));
  if (shortened) {
    signals.push(`It links through a link shortener (${shortened}), which hides where the link goes`);
  }
  if (replyTo && sender && replyTo !== sender) {
    signals.push(`Replies would go to another address than the sender's (${replyTo})`);
  }
  return signals;
}

const WHAT_SPAM_IS =
  "A message that starts a new conversation with a software company's support team (by email or the chat on its site). Spam is mail the team never wanted: unsolicited sales, SEO, design or development pitches, scams, phishing, fake notices from a brand, mass mailings. Not spam is anyone writing to the team about its product, their account, a purchase, a bug or an idea, complaints, a prospect's question and notices the team signed up for included. The state has the sender, the subject, the start of the message, signals that often give spam away (hints, not proof), the team's own guidance (follow it), and conversations the team marked as spam and as not spam.";

const DECISION = {
  spam: {
    type: "noul" as const,
    instructions: `${WHAT_SPAM_IS} Is this message spam?`,
    criteria: { true: "Spam: a pitch, a scam, phishing, a fake notice or a mass mailing the team never asked for", false: "Not spam: someone writing to the team, however short, angry or oddly worded" },
  },
};

/** The decision model's verdict: spam at SPAM_AT or more, and how sure it was. Null: no answer. */
export type SpamJudgement = { spam: boolean; probability: number } | null;

/** A model request taken out of the day's cap before it's sent: its meter records it, and one never answered is given back. */
export type Reserved = { meter: Meter; release: () => Promise<void> };
/** Takes a request of the day's cap for this model, or null where it's reached. */
export type Reserve = (model: string) => Promise<Reserved | null>;

/**
 * Check 6 on what a conversation says: the decision model, each request reserved first (`reserve`). While the provider
 * doesn't answer it's asked again after each of `retry.waits` where that request too would end by `retry.until` (the
 * hold's end). Never throws: a model that fails, or the day's cap reached, answers null.
 */
export async function judgeSpam(input: SpamInput, model: string, reserve: Reserve, retry?: { waits: readonly number[]; until: Date }): Promise<SpamJudgement> {
  const state = { ...input, text: input.text.slice(0, MESSAGE_CHARS) };
  // Whether a request sent after `wait` would still end within the hold.
  const fits = (wait: number) => Date.now() + wait + SPAM_ASK_MS <= retry!.until.getTime();
  for (const wait of [...(retry?.waits ?? []), null]) {
    const reserved = await reserve(model);
    if (!reserved) {
      return null;
    }
    let unanswered: unknown;
    try {
      const { noul } = (await decide(state, DECISION, { meter: reserved.meter, model, timeoutMs: SPAM_ASK_MS })).spam as { noul: number };
      return { spam: noul >= SPAM_AT, probability: noul };
    } catch (error) {
      if (wait === null || !providerDidNotAnswer(error) || !fits(wait)) {
        log.warn("The spam filter's model check failed: the conversation is released", { error });
        return null;
      }
      unanswered = error;
    } finally {
      await reserved.release();
    }
    log.warn("The spam filter's model didn't answer: asking again", { error: unanswered, wait });
    await new Promise((resolve) => setTimeout(resolve, wait));
    // Woken late (a busy event loop): no request that would end past the hold.
    if (!fits(0)) {
      log.warn("The spam filter's model didn't answer in time: the conversation is released");
      return null;
    }
  }
  return null;
}

/** The first message of a conversation, cut to `chars`. */
const firstMessage = { where: { author: "USER" as const, note: false }, orderBy: { createdAt: "asc" as const }, take: 1, select: { body: true } };

/** What the models read of a conversation: its sender, subject, first message and signals, the team's guidance and its marked examples. */
async function inputOf(conversationId: string) {
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: {
      projectId: true,
      subject: true,
      email: true,
      name: true,
      pathDueAt: true,
      spamHeldAt: true,
      spamMarkedAt: true,
      user: { select: { email: true, name: true } },
      project: { select: { spamGuidance: true } },
      messages: firstMessage,
    },
  });
  if (!conversation?.pathDueAt) {
    return null;
  }
  const { projectId } = conversation;
  if (!conversation.spamHeldAt || conversation.spamMarkedAt) {
    // A teammate has decided: nothing to ask.
    return { projectId, input: null };
  }
  const [examples, email] = await Promise.all([
    markedExamples(projectId, conversationId),
    prisma.inboundEmail.findFirst({ where: { projectId, conversationId }, orderBy: { createdAt: "asc" }, select: { replyTo: true } }),
  ]);
  const sender = conversation.email ?? conversation.user?.email.toLowerCase() ?? null;
  const name = conversation.name ?? conversation.user?.name ?? null;
  const text = conversation.messages[0]?.body ?? "";
  const input: SpamInput = {
    sender,
    name,
    subject: conversation.subject,
    text: text.slice(0, MESSAGE_CHARS),
    signals: spamSignals({ name, sender, text, replyTo: email?.replyTo }),
    guidance: conversation.project.spamGuidance,
    examples,
  };
  return { projectId, input, until: conversation.pathDueAt };
}

/** The latest conversations the team marked each way (but `except`), as the models read them. */
async function markedExamples(projectId: string, except?: string): Promise<SpamInput["examples"]> {
  const since = await historySince(projectId);
  const marked = (spam: boolean) =>
    prisma.conversation.findMany({
      // From the conversations themselves, as the plan's history shows them: an example is gone with its conversation.
      where: { AND: [visibleConversations(since), { projectId, spam, spamMarkedAt: { not: null }, ...(except && { id: { not: except } }) }] },
      orderBy: { spamMarkedAt: "desc" },
      take: EXAMPLES,
      select: { subject: true, messages: firstMessage },
    });
  const example = (row: { subject: string; messages: { body: string }[] }) => ({ subject: row.subject, text: (row.messages[0]?.body ?? "").slice(0, EXAMPLE_CHARS) });
  const [spam, notSpam] = await Promise.all([marked(true), marked(false)]);
  return { spam: spam.map(example), notSpam: notSpam.map(example) };
}

/** The part of the day's cap posts' and comments' checks may use: the rest is the Inbox's (reserveFor). */
export const WRITING_SHARE = 0.5;
/**
 * The team's tries a day (spam.try), a part of the cap counted on its own (`spam_tries`), so tries never leave the
 * Inbox's mail or posts' checks without theirs; at least one.
 */
export const TRY_SHARE = 0.1;

/**
 * Check 6 on what someone wrote, outside a conversation: a post or comment while it's written (judgeWriting), or a
 * message the team tries on Settings → Spam filter (spam.try). Null: no model here, or no answer (fails open, as a
 * conversation's check). "capped": not asked, its share of the day's cap used (`share`, reserveFor).
 */
export async function judgeMessage(
  projectId: string,
  message: { sender: string | null; name: string | null; subject: string; text: string },
  share = 1,
  feature: SpamFeature = "spam",
): Promise<SpamJudgement | "capped"> {
  const model = spamModel();
  if (!model) {
    return null;
  }
  const [project, examples] = await Promise.all([
    prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { spamGuidance: true } }),
    markedExamples(projectId),
  ]);
  const input: SpamInput = {
    ...message,
    text: message.text.slice(0, MESSAGE_CHARS),
    signals: spamSignals(message),
    guidance: project.spamGuidance,
    examples,
  };
  let capped = false;
  const reserve = reserveFor(projectId, share, feature);
  const judgement = await judgeSpam(input, model, async (name) => {
    const reserved = await reserve(name);
    capped = !reserved;
    return reserved;
  });
  return capped ? "capped" : judgement;
}

/**
 * Check 6 on a post or comment someone outside the team writes (docs/plan.md, Guest posting and voting): asked while it's
 * written, as it's held then or never (server/moderation.ts), where spamVerdict left it to the models. Spam at SPAM_AT or
 * more; fails open like a conversation's check (a model down, the day's cap reached: not spam).
 */
export async function judgeWriting(projectId: string, writing: { name: string | null; subject: string; text: string }): Promise<boolean> {
  const judgement = await judgeMessage(projectId, { sender: null, ...writing }, WRITING_SHARE);
  return judgement !== "capped" && !!judgement?.spam;
}

/**
 * The day's cap (UTC), per project: a request is recorded (`spam`, never charged) before it's sent, under a lock of the
 * project's, only while today's are under `spam.requestsPerDay`, so a burst of mail can't all see room at once. Its
 * meter fills the row in once it's answered; one never answered is given back. `share`: the part of the cap a caller may
 * fill (posts' and comments' checks stop at half, so a burst of them never leaves the Inbox's mail unchecked). Tries
 * (`spam_tries`) are counted apart, at least one a day.
 * ponytail: one count for both, so the Inbox may still use it all; a cap of their own if posts' checks need the whole of it.
 */
type SpamFeature = "spam" | "spam_tries";
const reserveFor =
  (projectId: string, share = 1, feature: SpamFeature = "spam"): Reserve =>
  async (model) => {
    const now = new Date();
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const id = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(40, hashtext(${projectId}))`;
      const used = await tx.aiUsage.count({ where: { projectId, feature, createdAt: { gte: today } } });
      const allowed = Math.floor(config().spam.requestsPerDay * share);
      if (used >= (feature === "spam_tries" ? Math.max(1, allowed) : allowed)) {
        return null;
      }
      const row = await tx.aiUsage.create({
        data: { projectId, feature, kind: "decision", model, inputTokens: 0, outputTokens: 0, credits: creditsEnabled() ? 0 : null },
        select: { id: true },
      });
      return row.id;
    });
    if (!id) {
      return null;
    }
    let answered = false;
    return {
      meter: async (usage) => {
        answered = true;
        await prisma.aiUsage.update({ where: { id }, data: usage }).catch((error: unknown) => log.error("Recording AI usage failed", { projectId, feature, ...usage, error }));
      },
      release: async () => {
        if (!answered) {
          await prisma.aiUsage.deleteMany({ where: { id } });
        }
      },
    };
  };

/**
 * Runs a held conversation's model checks, if they're still due (`pathDueAt`): asks the models, then settles the hold
 * with their verdict (settleHold, under the conversation's lock, once). A conversation a teammate marked meanwhile has
 * been decided: the answer is dropped. Returns whether this run was the one that settled it. Never throws.
 */
export async function runSpamChecks(conversationId: string): Promise<boolean> {
  try {
    const read = await inputOf(conversationId);
    if (!read) {
      return false;
    }
    const model = spamModel();
    const judgement = read.input && model ? await judgeSpam(read.input, model, reserveFor(read.projectId), { waits: SPAM_RETRY_WAITS_MS, until: read.until }) : null;
    return await settleHold(conversationId, judgement);
  } catch (error) {
    // Left due: the inbox-due job releases it.
    log.error("Running a conversation's spam checks failed", { conversationId, error });
    return false;
  }
}

/**
 * Runs the checks once the request that started the conversation has answered (`after`), never before it returns.
 * Outside a request (nothing to answer), the inbox-due job releases it when it's due.
 */
export function spamChecksAfter(conversationId: string) {
  try {
    after(() => runSpamChecks(conversationId));
  } catch {
    // Not in a request: `pathDueAt` has it.
  }
}

/**
 * The inbox-due job's minute (POST /api/inbox/due): the AI's turns left behind (`pathDueAt` on one the AI has, not held;
 * server/ai-turn.ts), and the conversations still held at `pathDueAt` (2 minutes on: a model
 * slow or down, a deploy, a crash) are released, asking nothing (it fails open). settleHold claims each under its lock,
 * so a release at once with the models' verdict, or two minutes at once, settle it once. Returns how many this run settled.
 */
export async function runDueInbox(now = new Date()): Promise<{ checked: number }> {
  // Held for 2 minutes is due too, whatever `pathDueAt` says: a release from before may have cleared it alone. Not one
  // a teammate marked as spam during the hold, which keeps `spamHeldAt` for a later Not spam: the second condition is the
  // partial index's own (conversation_spamHeldAt_idx), word for word, so it reads only holds left to settle.
  // The oldest first, so a flood can't keep any one waiting past a few minutes.
  // The spam filter's work and the AI's turns apart, each with its own limit, so a backlog of either never keeps the
  // other waiting: a hold must be released within minutes, whatever turns are left.
  const [due, turns] = await Promise.all([
    prisma.$queryRaw<{ id: string }[]>`
      SELECT "id", "createdAt" FROM "conversation" WHERE "pathDueAt" <= ${now} AND ("spamHeldAt" IS NOT NULL OR "handledBy" <> 'AI')
      UNION
      SELECT "id", "createdAt" FROM "conversation" WHERE "spamHeldAt" IS NOT NULL AND ("spamMarkedAt" IS NULL OR NOT "spam") AND "spamHeldAt" <= ${new Date(now.getTime() - SPAM_HOLD_MS)}
      ORDER BY "createdAt" LIMIT 100`,
    // The AI's turns their requests didn't run (server/ai-turn.ts), the longest due first.
    // ponytail: a few per run, the rest left due for the next minutes (a backlog past 10 minutes is handed over).
    prisma.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "conversation" WHERE "pathDueAt" <= ${now} AND "spamHeldAt" IS NULL AND "handledBy" = 'AI'
      ORDER BY "pathDueAt" LIMIT ${AI_TURNS_AT_ONCE}`.then((rows) => rows.map((row) => row.id)),
  ]);
  let checked = 0;
  // Run once this request has answered, so their model calls never hold up the holds here or the worker's request (or
  // now, outside a request). Those taken are due again a minute on as they're queued, so the next run leaves them to their
  // turn, which still claims them.
  if (turns.length > 0) {
    await prisma.conversation.updateMany({ where: { id: { in: turns }, pathDueAt: { lte: now } }, data: { pathDueAt: new Date(now.getTime() + AI_TURN_DUE_MS) } });
    const runTurns = async () => (await Promise.all(turns.map(runAiTurn))).filter((outcome) => outcome !== "nothing").length;
    try {
      after(runTurns);
      checked += turns.length;
    } catch {
      checked += await runTurns();
    }
  }
  for (const { id } of due) {
    if (await settleHold(id, null).catch((error: unknown) => log.error("Releasing a held conversation failed", { conversationId: id, error }))) {
      checked++;
    }
  }
  return { checked };
}
