/** What a team could say it would use (project.update's `uses`, kept for released clients): the products' switches (`productsOff`) took its place. */
export const PROJECT_USE_KEYS = ["feedback", "docs", "changelog", "support"] as const;

export type ProjectUse = (typeof PROJECT_USE_KEYS)[number];

/** Home's "Get set up" steps, in the order a team does them (server/home.ts): project.update's `skipSetupStep` takes one. */
export const SETUP_STEP_KEYS = ["import", "brand", "article", "ask", "github", "changelog", "widget", "support", "sso", "team"] as const;
