import { prisma } from "@tuti/db";
import { config, DEFAULT_PER_SECOND, plansEnabled, projectEmailSender } from "@tuti/shared";

import { perSecond } from "./email-provider";
import { lessShare } from "./send-limits";

/**
 * Lists of emails sent one by one (the team's replies, a post's followers), a few at once over Tuti's own SMTP. Every list
 * in this process takes its turns in one queue, first come, first served. A list waits for one turn at a time, so lists take
 * turns: a customer's reply is never behind all of a popular post's voters.
 */

/** Emails going at once. */
const TOGETHER = 8;
/** After a refusal, how long they go one at a time: as long as one refused may be asked again, well inside its claim (10 minutes). */
const REFUSED_MS = 60_000;
/** While a changelog's emails go out, which have the server's rate (one took its slot this lately), they go one at a time too. */
const ANNOUNCING_MS = 10_000;

/** Sends one email, once more where the server refused it for being beside others. */
export type Gently = <R>(email: () => Promise<R>) => Promise<R>;

const waiting: ((alone: boolean) => void)[] = [];
let going = 0;
let oneAtATimeUntil = -Infinity;
/**
 * When the latest turns began, for the server's rate. On a clock nobody sets back, as every time here.
 * ponytail: each worker counts its own; where several run, count them in the database, as send-limits.ts does.
 */
let begunAt: number[] = [];
let announcingReadAt = -Infinity;
let timer: NodeJS.Timeout | undefined;

/** Milliseconds till another may begin, unless one ends first. The only one is never held: one after another is how they always went. */
function held(): number {
  const now = performance.now();
  // Less the share left for other mail (sign-in links), as a changelog's.
  const { smtp } = config().email;
  const rate = lessShare(perSecond(smtp?.perSecond ?? DEFAULT_PER_SECOND), smtp?.otherMailShare ?? 0.1);
  begunAt = begunAt.slice(-rate.max);
  if (going === 0) {
    return 0;
  }
  if (now < oneAtATimeUntil) {
    return oneAtATimeUntil - now;
  }
  if (going >= TOGETHER) {
    return Infinity;
  }
  return begunAt.length < rate.max ? 0 : Math.max(0, begunAt[0]! + rate.ms - now);
}

function next() {
  clearTimeout(timer);
  while (waiting.length > 0) {
    const ms = held();
    if (ms > 0) {
      timer = ms === Infinity ? undefined : setTimeout(next, ms);
      return;
    }
    going++;
    begunAt.push(performance.now());
    waiting.shift()!(performance.now() < oneAtATimeUntil);
  }
}

/** Waits for a turn. True: nothing else goes beside it. */
async function turn(): Promise<boolean> {
  if (performance.now() - announcingReadAt > 1000) {
    announcingReadAt = performance.now();
    const slotAt = { gt: new Date(Date.now() - ANNOUNCING_MS) };
    if (await prisma.changelogEmail.findFirst({ where: { slotAt }, select: { entryId: true } }).then(Boolean, () => true)) {
      oneAtATimeUntil = Math.max(oneAtATimeUntil, performance.now() + ANNOUNCING_MS);
    }
  }
  return new Promise((begin) => {
    waiting.push(begin);
    next();
  });
}

function end() {
  going--;
  next();
}

/**
 * Whether the server said it doesn't have the email, for now (4xx), as those that take few connections or emails at once do.
 * Not one refused for its address (at RCPT TO, or 450 for the whole email) or by a server going down (421 for it).
 */
function refusedForNow(error: unknown): boolean {
  const { responseCode = 0, command } = error as { responseCode?: number; command?: string };
  return responseCode >= 400 && responseCode < 500 && command !== "RCPT TO" && !(command === "DATA" && (responseCode === 450 || responseCode === 421));
}

/**
 * Runs `each` for one of the list after another (its claim and its charge, in order, as ever); what it hands to `send` (which
 * never rejects) goes on by itself while the next one is taken. "stop" from it ends the list. Returns once every email has
 * ended; an error ends the list too, and is thrown then. One after another still: through a provider's API, which has its own
 * pace, and where plans are sold, so one that fails gives back the month's place before the next is charged.
 */
export async function emailsTogether<T>(list: T[], each: (item: T, send: (email: (gently: Gently) => Promise<void>) => Promise<void>) => Promise<"stop" | void>): Promise<void> {
  const together = !projectEmailSender() && !plansEnabled();
  const sent: Promise<void>[] = [];
  const broken: unknown[] = [];
  try {
    for (const item of list) {
      const alone = together ? await turn() : true;
      const startedAt = performance.now();
      const gently: Gently = async (email) => {
        try {
          return await email();
        } catch (error) {
          if (alone || !refusedForNow(error)) {
            throw error;
          }
          // Asked again with nothing beside it, whichever list the others are of; too late, another run may have its claim.
          oneAtATimeUntil = performance.now() + REFUSED_MS;
          end();
          await turn();
          if (performance.now() - startedAt >= REFUSED_MS) {
            throw error;
          }
          return email();
        }
      };
      let handed = false;
      const send = (email: (gently: Gently) => Promise<void>) => {
        handed = true;
        const one = email(gently)
          .catch((error: unknown) => void broken.push(error))
          .finally(() => together && end());
        sent.push(one);
        return one;
      };
      try {
        if (broken.length > 0 || (await each(item, send)) === "stop") {
          break;
        }
      } finally {
        // Nobody to email after all.
        if (together && !handed) {
          end();
        }
      }
      if (!together) {
        await sent.at(-1);
      }
    }
  } finally {
    await Promise.all(sent);
  }
  if (broken.length > 0) {
    throw broken[0];
  }
}
