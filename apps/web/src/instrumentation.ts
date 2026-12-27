import { assertEnv, assertProjectEmailSettings, billingConfig, checkAiProvider, checkConfig, log } from "@tuti/shared";

// Runs once when the server starts (not during `next build`).
export async function register() {
  assertEnv(["DATABASE_URL", "BETTER_AUTH_SECRET", "APP_URL", "PORTAL_URL_TEMPLATE"]);
  assertProjectEmailSettings();
  // Once, where the server's code runs (not again for the edge runtime): a bad value stops start-up, the values are logged.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    checkConfig();
    billingConfig();
    if (process.env.NODE_ENV === "production") {
      (await import("@/server/shutdown")).stopPromptly();
    }
    // Not awaited: a slow or wrong AI provider is logged, never holds up the start (AI is optional).
    void checkAiProvider();
    // Articles' hashes missing (from before they were stored, or a previous release's writes during the deploy), stored
    // without waiting for the hourly job, which never runs with jobs inline (docs/plan.md L10). Not awaited either.
    const { fillChangelogSlugs, fillSourceHashes, gatherMissingStatistics, logOldFormProjects } = await import("@tuti/jobs");
    void fillSourceHashes(log).catch((error: unknown) => log.error("Storing articles' hashes failed", { error }));
    // Published changelog entries' slugs missing (from before entries had them, or a previous release's publishes during
    // the deploy): their addresses are their numbers until then. Not awaited.
    void fillChangelogSlugs(log).catch((error: unknown) => log.error("Setting changelog entries' slugs failed", { error }));
    // Projects whose mail names keep the old address once the new one is on (Email providers, EP7): named each start.
    void logOldFormProjects().catch((error: unknown) => log.error("Listing projects on the old email address failed", { error }));
    // Large tables Postgres has no statistics for (it was moved to a newer version): not awaited, the start never waits on it.
    void gatherMissingStatistics(log).catch((error: unknown) => log.error("Gathering Postgres's missing statistics failed", { error }));
  }
  // Without Hatchet (jobs inline), nothing runs on a schedule: the server applies Autopilot's due updates itself, every minute,
  // emails posts' authors the comments due to them (comment-emails-due), and every 10 minutes analyses again what the AI
  // provider didn't answer, once it's due (code-change-retries). Imports whose wait is over, or that are stuck, go on
  // each minute (resume-imports), and those that haven't moved for a day are failed, their keys cleared, each hour. The
  // spam filter's model checks a deploy or a crash left behind run each minute too (inbox-due).
  // (Journeys turn it off, AUTOPILOT_TIMER=off, and run the minute by hand at /api/autopilot/due.)
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.JOBS_DRIVER === "inline" && process.env.AUTOPILOT_TIMER !== "off") {
    const { runDueAutopilot } = await import("@/server/operations/code-changes");
    const { failLostExports, handlers, sendAutopilotDigests, sendAutopilotEmails } = await import("@tuti/jobs");
    // Exports this server was building when it stopped: failed, so Export starts again at once.
    void failLostExports().catch((error) => log.error("Failing lost exports failed", { error }));
    const minute = async () => {
      await runDueAutopilot();
      await sendAutopilotEmails();
      await sendAutopilotDigests();
    };
    setInterval(() => void minute().catch((error) => log.error("Autopilot's minute failed", { error })), 60_000).unref();
    const { runDueInbox } = await import("@/server/spam-models");
    setInterval(() => void runDueInbox().catch((error) => log.error("The inbox's minute failed", { error })), 60_000).unref();
    setInterval(() => void handlers.commentEmailsDue({}, log).catch((error) => log.error("Comment emails' minute failed", { error })), 60_000).unref();
    setInterval(() => void handlers.retryCodeChanges({}, log).catch((error) => log.error("Autopilot's retries failed", { error })), 10 * 60_000).unref();
    setInterval(() => void handlers.resumeImports({}, log).catch((error) => log.error("Resuming imports failed", { error })), 60_000).unref();
    // The steps giving teams' own email domains a key, each minute in their first hour (work-email-key-steps; EP3).
    setInterval(() => void handlers.workEmailKeySteps({}, log).catch((error) => log.error("Working email domains' key steps failed", { error })), 60_000).unref();
    setInterval(() => void handlers.retryArticleTranslations({}, log).catch((error) => log.error("Retrying article translations failed", { error })), 15 * 60_000).unref();
    // A changelog entry's emails still due (one whose announcement waited for its translations past ANNOUNCEMENT_WAITS_MS,
    // or whose sending failed): every 10 minutes, as its cron runs on Hatchet.
    setInterval(() => void handlers.resubmitChangelogEmails({}, log).catch((error) => log.error("Resubmitting changelog emails failed", { error })), 10 * 60_000).unref();
    setInterval(() => void handlers.failStaleImports({}, log).catch((error) => log.error("Failing stale imports failed", { error })), 60 * 60_000).unref();
    // Each project's text companies brought across, once (CO1b): every 10 minutes, as its cron runs on Hatchet.
    setInterval(() => void handlers.moveTextCompanies({}, log).catch((error) => log.error("Moving text companies failed", { error })), 10 * 60_000).unref();
    setInterval(() => void handlers.linkChecksDue({}, log).catch((error) => log.error("Starting link checks failed", { error })), 60 * 60_000).unref();
    // Websites the AI answers from read again weekly, and reads a restart cut short failed (knowledge-reads-due): hourly.
    setInterval(() => void handlers.knowledgeReadsDue({}, log).catch((error) => log.error("Starting knowledge sources' reads failed", { error })), 60 * 60_000).unref();
    // Exports' files deleted once their days are over (expire-exports): hourly.
    setInterval(() => void handlers.expireExports({}, log).catch((error) => log.error("Expiring exports failed", { error })), 60 * 60_000).unref();
    // New and changed articles' search words stored (store-search-words): every 5 minutes, as its cron runs on Hatchet.
    setInterval(() => void handlers.storeSearchWords({}, log).catch((error) => log.error("Storing articles' search words failed", { error })), 5 * 60_000).unref();
    const { fillSourceHashes } = await import("@tuti/jobs");
    setInterval(() => void fillSourceHashes(log).catch((error) => log.error("Storing articles' hashes failed", { error })), 60 * 60_000).unref();
  }
}
