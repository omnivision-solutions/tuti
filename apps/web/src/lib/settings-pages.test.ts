import { afterEach, expect, test, vi } from "vitest";

import { settingsGroups } from "./settings-pages";

afterEach(() => {
  vi.unstubAllEnvs();
});

const menu = (admin: boolean) => settingsGroups("acme", admin).map((group) => [group.title, ...group.pages.map((page) => page.title)]);

test("Settings' menu: a setting under the product it changes, the shared groups around them; a member sees only Team & roles", () => {
  // AI with Autopilot: an OpenRouter key.
  vi.stubEnv("OPENAI_API_KEY", "sk-or-v1-test");
  vi.stubEnv("OPENAI_BASE_URL", "");
  expect(menu(true)).toEqual([
    ["Project", "General", "Team & roles", "Billing", "Import"],
    ["Users and access", "Access", "Single sign-on", "User properties", "Groups"],
    ["Portal and widget", "Branding", "Navigation", "Widget", "Domain", "SEO", "Languages", "Custom code"],
    ["Inbox", "Inbox and email", "AI replies", "Workflows", "Spam"],
    ["Feedback and changelog", "Feedback", "Tags", "Changelog"],
    ["Docs", "Docs home", "Article page", "AI answers"],
    ["AI", "Autopilot", "Screenshots"],
    ["Developers", "Integrations", "API keys and webhooks"],
  ]);
  expect(menu(false)).toEqual([["Project", "Team & roles"]]);
  // /settings opens the first page: General, or a member's only one.
  expect(settingsGroups("acme", true)[0]!.pages[0]!.href).toBe("/app/acme/settings/general");
  expect(settingsGroups("acme", false)[0]!.pages[0]!.href).toBe("/app/acme/settings/team");
});

test("without AI on the server, AI replies and Autopilot leave the menu; AI answers, Changelog and Screenshots stay", () => {
  vi.stubEnv("OPENAI_API_KEY", "");
  const groups = Object.fromEntries(menu(true).map(([title, ...pages]) => [title, pages]));
  expect(groups.Inbox).toEqual(["Inbox and email", "Workflows", "Spam"]);
  expect(groups.AI).toEqual(["Screenshots"]);
  expect(groups.Docs).toContain("AI answers");
  // Its covers need no AI.
  expect(groups["Feedback and changelog"]).toEqual(["Feedback", "Tags", "Changelog"]);
});
