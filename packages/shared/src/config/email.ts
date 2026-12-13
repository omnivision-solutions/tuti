import { z } from "zod";

/** Today's limits where nothing else says (docs/plan.md, Email providers, EP14): the whole server's, every worker together. */
export const DEFAULT_PER_SECOND = 10;
export const DEFAULT_PER_DAY = 40000;

const share = z
  .number()
  .min(0)
  .max(0.9)
  .describe("The share of each limit left for other mail (sign-in links, replies, notifications): changelog emails take the rest")
  .default(0.1);

/**
 * Projects' email through each provider (docs/plan.md, Email providers, EP14): limits for the whole server, every worker
 * together, which changelog emails keep within, less the share left for other mail. Amazon SES's and PostShiba's are read from their APIs;
 * these only set them lower. Plain SMTP says nothing, so its section holds the limits themselves. Add a section only once
 * no release before this one runs: those refuse keys they don't know.
 */
export const email = z
  .strictObject({
    ses: z
      .strictObject({
        perSecond: z.number().positive().optional().describe("Emails a second at most, lower than SES's sending rate (read from SES)"),
        perHour: z.number().int().positive().optional().describe("Emails in any hour at most"),
        perDay: z.number().int().positive().optional().describe("Emails in any 24 hours at most, lower than SES's quota (read from SES)"),
        otherMailShare: share,
      })
      .optional(),
    postshiba: z
      .strictObject({
        perSecond: z.number().positive().optional().describe("Emails a second at most"),
        perHour: z.number().int().positive().optional().describe("Emails in any hour at most, lower than the cluster's hourly limit (read from PostShiba)"),
        perDay: z.number().int().positive().optional().describe("Emails in any 24 hours at most, lower than the cluster's (read from PostShiba)"),
        otherMailShare: share,
      })
      .optional(),
    smtp: z
      .strictObject({
        perSecond: z.number().positive().describe("Emails a second your mail server takes").default(DEFAULT_PER_SECOND),
        perHour: z.number().int().positive().optional().describe("Emails in any hour your mail server takes"),
        perDay: z.number().int().positive().describe("Emails in any 24 hours your mail server takes").default(DEFAULT_PER_DAY),
        otherMailShare: share,
      })
      .optional(),
    changelogPerSecond: z.number().positive().optional().describe("Replaced by `email.ses` and `email.smtp`: changelog emails a second, in place of the default, until the sending provider's section is set"),
    changelogPerDay: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Replaced by `email.ses` and `email.smtp`: changelog emails in any 24 hours, in place of the default, until the sending provider's section is set; 0: no limit"),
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

/** The keys `email.ses` and `email.smtp` replace, still set: a warning at start. */
export const EMAIL_REPLACED = ["changelogPerSecond", "changelogPerDay"] as const;
