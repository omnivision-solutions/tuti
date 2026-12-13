import { z } from "zod";

/**
 * Changelog emails to subscribers, the one email sent to a whole list at once: how fast, and how many a day, across every
 * project, so a large list stays within the mail provider's limits and leaves room for every other email (sign-in links,
 * support replies). Counted in each worker process: with more than one worker, divide the rate between them.
 */
export const email = z
  .strictObject({
    changelogPerSecond: z.number().positive().describe("Changelog emails to subscribers sent a second, across every project, by each worker process (with several workers, divide your mail provider's sending rate between them)").default(10),
    changelogPerDay: z
      .number()
      .int()
      .min(0)
      .describe("Changelog emails to subscribers sent in any 24 hours, across every project; the rest go as room comes. Each list sending at once may pass it by up to 500, so keep it well under your mail provider's daily quota, with room for the other emails; 0: no limit")
      .default(40000),
    domainCallsPerHour: z
      .number()
      .int()
      .min(10)
      .describe(
        "Calls to the mail provider's API about teams' own domains an hour while one takes a new key or waits for its check (giving the key, reading its state), a tenth of them kept for teams' own checks; the rest wait for the next hour. Keep it under your provider account's limit",
      )
      .default(1000),
  })
  .prefault({});
