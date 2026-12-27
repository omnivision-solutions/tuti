import { setTimeout as wait } from "node:timers/promises";

import { prisma } from "@tuti/db";
import { config, DEFAULT_PER_SECOND, plansEnabled, projectEmailSender } from "@tuti/shared";

import { perSecond } from "./email-provider";

/**
 * Lists of emails sent one by one (the team's replies, a post's followers), a few at once over Tuti's own SMTP: one after
 * another, each waited for the whole exchange of the one before. What a list always had it keeps: its next email starts as
 * soon as none of its own is on its way. Any beside it are extra, and only while the mail server has room.
 */

/** This process's emails begun and not ended, at most, before a list begins one beside its own. */
const TOGETHER = 8;
/** One refused is asked again within this of its start, or not at all: well inside its claim (10 minutes), so no other run has it. */
const ASK_AGAIN_MS = 60_000;
/** A changelog's emails are going out while one took its slot this lately: they have the server's rate, so lists add nothing. */
const ANNOUNCING_MS = 10_000;

/** Sends one email, asking again where it was refused for being beside others (`gently`, below). */
export type Gently = <R>(email: () => Promise<R>) => Promise<R>;

// Every list's in this process: the mail server sees them all.
let going = 0;
/** When the latest of them were begun (a thousand at most), for the server's rate. On a clock nobody sets back, as every time here. */
let begunAt: number[] = [];
/** Emails being sent (not still being prepared), and how many ever were. */
const sending = new Set<Promise<unknown>>();
let sent = 0;
/** Refused ones waiting to be asked again, and the last one's turn. */
let asking = 0;
let lastAsked: Promise<unknown> = Promise.resolve();
let announcing = { readAt: -Infinity, now: Promise.resolve(false) };

/** Whether a list may begin an email beside its others, `atOnce` going at most. */
async function roomBeside(atOnce: number): Promise<boolean> {
  const rate = perSecond(config().email.smtp?.perSecond ?? DEFAULT_PER_SECOND);
  begunAt = begunAt.filter((at) => at > performance.now() - rate.ms);
  if (asking > 0 || going >= atOnce || begunAt.length >= rate.max) {
    return false;
  }
  if (performance.now() - announcing.readAt > 1000) {
    const since = new Date(Date.now() - ANNOUNCING_MS);
    announcing = { readAt: performance.now(), now: prisma.changelogEmail.findFirst({ where: { slotAt: { gt: since } }, select: { entryId: true } }).then(Boolean, () => true) };
  }
  return !(await announcing.now);
}

function begin<R>(email: () => Promise<R>): Promise<R> {
  sent++;
  const one = email();
  sending.add(one);
  const ended = () => void sending.delete(one);
  one.then(ended, ended);
  return one;
}

/**
 * Runs `each` for one of the list after another (its claim and its charge, in order, as ever); what it hands to `send` (which
 * never rejects) goes on by itself while the next one is taken. "stop" from it ends the list. Returns once every email has
 * ended; an error ends the list too, and is thrown then. One after another still: through a provider's API, which has its own
 * pace, and where plans are sold, so one that fails gives back the month's place before the next is charged.
 */
export async function emailsTogether<T>(list: T[], each: (item: T, send: (email: (gently: Gently) => Promise<void>) => Promise<void>) => Promise<"stop" | void>): Promise<void> {
  const together = !projectEmailSender() && !plansEnabled();
  let atOnce = TOGETHER;
  /**
   * Servers that take few connections or emails at once refuse the rest for now (4xx: they don't have it), which going one by
   * one never met. One refused so beside others is asked once more by itself, after them, and the list has half as many going
   * from then on. Not one refused for its address (at RCPT TO, or 450 for the whole email) or by a server
   * going down (421 for it), nor one whose fate isn't known (no answer): those fail, as ever.
   */
  const gently: Gently = async (email) => {
    const startedAt = performance.now();
    const others = sending.size > 0;
    const nth = sent + 1;
    try {
      return await begin(email);
    } catch (error) {
      const { responseCode = 0, command } = error as { responseCode?: number; command?: string };
      const notOurs = command === "RCPT TO" || (command === "DATA" && (responseCode === 450 || responseCode === 421));
      if (!together || !(others || sent > nth) || responseCode < 400 || responseCode >= 500 || notOurs) {
        throw error;
      }
      atOnce = Math.max(1, atOnce >> 1);
      asking++;
      const again = lastAsked.then(async () => {
        const left = () => ASK_AGAIN_MS - (performance.now() - startedAt);
        if (left() > 0) {
          await Promise.race([Promise.allSettled([...sending]), wait(left(), undefined, { ref: false })]);
        }
        if (left() <= 0) {
          throw error;
        }
        return begin(email);
      });
      lastAsked = again.catch(() => {});
      return again.finally(() => asking--);
    }
  };

  const mine = new Set<Promise<void>>();
  const broken: unknown[] = [];
  const send = (email: (gently: Gently) => Promise<void>) => {
    going++;
    begunAt = [...begunAt.slice(-999), performance.now()];
    const one = email(gently)
      .catch((error: unknown) => void broken.push(error))
      .finally(() => {
        going--;
        mine.delete(one);
      });
    mine.add(one);
    return one;
  };
  try {
    for (const item of list) {
      while (mine.size > 0 && !(together && (await roomBeside(atOnce)))) {
        await Promise.race([...mine, ...(together ? [wait(10)] : [])]);
      }
      if (broken.length > 0 || (await each(item, send)) === "stop") {
        break;
      }
    }
  } finally {
    await Promise.all(mine);
  }
  if (broken.length > 0) {
    throw broken[0];
  }
}
