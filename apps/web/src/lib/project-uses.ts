/** What a team can say it will use, after "Create project" (project.update's `uses`): sample content follows it until ST41; Home follows the switches (`productsOff`). */
export const PROJECT_USES = {
  feedback: { label: "Feedback", description: "Posts, votes and a roadmap" },
  docs: { label: "Docs", description: "A help center with AI answers" },
  changelog: { label: "Changelog", description: "What's new" },
  support: { label: "Support", description: "A shared inbox" },
} as const;

export type ProjectUse = keyof typeof PROJECT_USES;

export const PROJECT_USE_KEYS = Object.keys(PROJECT_USES) as [ProjectUse, ...ProjectUse[]];

/** Home's "Get set up" steps, in the order a team does them (server/home.ts): project.update's `skipSetupStep` takes one. */
export const SETUP_STEP_KEYS = ["import", "brand", "article", "ask", "github", "changelog", "widget", "support", "sso", "team"] as const;
