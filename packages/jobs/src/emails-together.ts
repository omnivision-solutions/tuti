import { prisma } from "@tuti/db";
import { config, DEFAULT_PER_SECOND, plansEnabled, projectEmailSender } from "@tuti/shared";

import { perSecond } from "./email-provider";
import { lessShare } from "./send-limits";

/**
 * Lists of emails sent one by one (the team's replies, a post's followers), a few at once over Tuti's own SMTP. A list with
 * none of its own going begins its next at once, as it always did. Any beside it wait for a turn in one queue for the whole
 * process, first come, first served.
 */

/** Emails going at once, at most, before one begins beside its list's others. */
const TOGETHER = 8;
/** After a refusal, how long only one goes in the whole process: as long as one refused may be asked again, well inside its claim (10 minutes). */
const REFUSED_MS = 60_000;
/** While a changelog's emails go out (one took its slot this lately), which have the server's rate, none goes beside its list's others. */
const ANNOUNCING_MS = 10_000;

/** Sends one email, once more where the server refused it for being beside others. */
export type Gently = <R>(email: () => Promise<R>) => Promise<R>;

/** A list, by how many of its emails are going. */
type List = { going: number };
const waiting: { list: List; begin: (alone: boolean) => void }[] = [];
let going = 0;
let oneAtATimeUntil = -Infinity;
let announcingUntil = -Infinity;
let announcingReadAt = -Infinity;
/**
 * When the latest turns began (a thousand at most), for the server's rate. On a clock nobody sets back, as every time here.
 * ponytail: each worker counts its own; where several run, count them in the database, as send-limits.ts does.
 */
let begunAt: number[] = [];
let timer: NodeJS.Timeout | undefined;

/** Milliseconds till one may begin beside others, unless one ends first. */
function held(now: number): number {
  if (now < announcingUntil) {
    return announcingUntil - now;
  }
  if (going >= TOGETHER) {
    return Infinity;
  }
  // Less the share left for other mail (sign-in links), as a changelog's.
  const { smtp } = config().email;
  const rate = lessShare(perSecond(smtp?.perSecond ?? DEFAULT_PER_SECOND), smtp?.otherMailShare ?? 0.1);
  return Math.max(0, (begunAt.at(-rate.max) ?? -Infinity) + rate.ms - now);
}

function next() {
  clearTimeout(timer);
  while (waiting.length > 0) {
    const now = performance.now();
    const alone = now < oneAtATimeUntil;
    const idle = waiting.findIndex(({ list }) => list.going === 0);
    const ms = alone ? (going === 0 ? 0 : oneAtATimeUntil - now) : idle >= 0 ? 0 : held(now);
    if (ms > 0) {
      timer = ms === Infinity ? undefined : setTimeout(next, ms);
      return;
    }
    const [{ list, begin }] = waiting.splice(alone ? 0 : Math.max(idle, 0), 1) as [(typeof waiting)[number]];
    going++;
    list.going++;
    begunAt = [...begunAt.slice(-999), now];
    begin(alone);
  }
}

/** Waits for a list's turn. True: nothing else goes beside it. */
async function turn(list: List): Promise<boolean> {
  if (performance.now() - announcingReadAt > 1000) {
    announcingReadAt = performance.now();
    const slotAt = { gt: new Date(Date.now() - ANNOUNCING_MS) };
    if (await prisma.changelogEmail.findFirst({ where: { slotAt }, select: { entryId: true } }).then(Boolean, () => true)) {
      announcingUntil = performance.now() + ANNOUNCING_MS;
    }
  }
  return new Promise((begin) => {
    waiting.push({ list, begin });
    next();
  });
}

function end(list: List) {
  going--;
  list.going--;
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
export async function emailsTogether<T>(items: T[], each: (item: T, send: (email: (gently: Gently) => Promise<void>) => Promise<void>) => Promise<"stop" | void>): Promise<void> {
  const together = !projectEmailSender() && !plansEnabled();
  const list: List = { going: 0 };
  const sent: Promise<void>[] = [];
  const broken: unknown[] = [];
  try {
    for (const item of items) {
      const alone = together ? await turn(list) : true;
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
          end(list);
          await turn(list);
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
          .finally(() => together && end(list));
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
          end(list);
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
