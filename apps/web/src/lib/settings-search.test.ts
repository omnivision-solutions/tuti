import { afterEach, expect, test, vi } from "vitest";

import { settingsGroups } from "./settings-pages";
import { searchSettings } from "./settings-search";

afterEach(() => {
  vi.unstubAllEnvs();
});

/** What the search shows: each group, its pages, and under a page the settings that matched. */
const search = (query: string, admin = true) =>
  searchSettings(settingsGroups("acme", admin), query).map((group) => [group.title, ...group.pages.map((page) => [page.title, ...page.settings.map((setting) => setting.name)])]);

test("the menu's search finds pages by name, by the settings on them and by the words a team uses, case and accents aside", () => {
  vi.stubEnv("OPENAI_API_KEY", "sk-or-v1-test");
  vi.stubEnv("OPENAI_BASE_URL", "");
  // A page's name, from the start of a word.
  expect(search("work")).toEqual([["Inbox", ["Workflows"]]]);
  // Its settings, named under it; a setting with a card to go to goes there.
  expect(search("LOGO")).toEqual([["Portal & widget", ["Branding", "Logo", "Dark mode logo"]]]);
  // Old addresses are Address's card (they cover the whole portal); the help center's home and article page are Help center's.
  expect(search("redirects")).toEqual([["Portal & widget", ["Address", "Redirects"]]]);
  expect(search("old addresses")).toEqual([["Portal & widget", ["Address", "Old addresses"]]]);
  expect(searchSettings(settingsGroups("acme", true), "old addresses")[0]!.pages[0]!.settings).toEqual([{ name: "Old addresses", id: "redirects" }]);
  expect(searchSettings(settingsGroups("acme", true), "copy as markdown")[0]!.pages[0]!.settings).toEqual([{ name: "Copy as Markdown", id: "article-page" }]);
  // Billing's usage, whatever its cards are called (a month's each once there's usage): the section they're in; and Tuti AI's this month.
  expect(searchSettings(settingsGroups("acme", true), "usage").flatMap((group) => group.pages.map((page) => [page.href, page.settings]))).toEqual([
    ["/app/acme/settings/billing", [{ name: "Usage", id: "usage" }]],
    ["/app/acme/settings/tuti-ai", [{ name: "Usage", id: "usage" }]],
  ]);
  // SEO's and Custom code's settings are Branding's cards now: their names, and their words, find them there.
  expect(searchSettings(settingsGroups("acme", true), "page title")).toEqual([
    { title: "Portal & widget", pages: [{ title: "Branding", href: "/app/acme/settings/branding", settings: [{ name: "Page title", id: "search-sharing" }] }] },
  ]);
  expect(searchSettings(settingsGroups("acme", true), "custom code")[0]!.pages[0]!.settings).toEqual([{ name: "Custom code", id: "custom-code" }]);
  expect(search("seo")).toEqual([["Portal & widget", ["Branding"]]]);
  expect(search("css")).toEqual([["Portal & widget", ["Branding"]]]);
  // Words a team might use: the page alone.
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "tuti.email.example");
  expect(search("smtp")).toEqual([["Inbox", ["Email"]]]);
  expect(searchSettings(settingsGroups("acme", true), "support address")[0]!.pages[0]!.settings).toEqual([{ name: "Support address", id: "address" }]);
  // Spam is Workflows' first step: its settings go to its page, under Workflows.
  expect(search("spam")).toEqual([["Inbox", ["Workflows", "Spam filter"]]]);
  expect(searchSettings(settingsGroups("acme", true), "test a message")[0]!.pages[0]!.settings).toEqual([{ name: "Test a message", href: "/app/acme/settings/workflows/spam" }]);
  // Delete project is owners' alone, so a word: General.
  expect(search("delete project")).toEqual([["Project", ["General"]]]);
  // Links are Navigation's (the portal's header, Docs sidebar and footer links), not Branding's.
  expect(search("footer")).toEqual([["Portal & widget", ["Navigation"]]]);
  expect(search("Webhöoks")).toEqual([["Connections", ["MCP & API", "Webhooks"]]]);
  // Feedback › General's settings go to their cards.
  const feedback = (query: string) => searchSettings(settingsGroups("acme", true), query).flatMap((group) => group.pages).find((page) => page.href.endsWith("/settings/feedback"))?.settings;
  expect(feedback("hold for approval")).toEqual([{ name: "Hold for approval", id: "moderation" }]);
  expect(feedback("a post's value")).toEqual([{ name: "A post's value", id: "value" }]);
  expect(feedback("guests can post")).toEqual([{ name: "Guests can post and vote", id: "posting-and-voting" }]);
  // Inbox › General's too.
  const inbox = (query: string) => searchSettings(settingsGroups("acme", true), query).flatMap((group) => group.pages).find((page) => page.href.endsWith("/settings/support"))?.settings;
  expect(inbox("office hours")).toEqual([{ name: "Office hours", id: "office-hours" }]);
  // Chat's one switch is the widget's Messages tab (ST14): Widget finds it, at its card, the Inbox doesn't.
  expect(inbox("messages")).toBeUndefined();
  const widget = (query: string) => searchSettings(settingsGroups("acme", true), query).flatMap((group) => group.pages).find((page) => page.href.endsWith("/settings/widget"))?.settings;
  expect(widget("messages")).toEqual([{ name: "Messages", id: "tabs" }]);
  expect(search("ask a person")).toEqual([["Portal & widget", ["Widget"]]]);
  // Boards are managed beside tags: each finds its card.
  expect(search("new board")).toEqual([["Feedback", ["Boards & tags", "New board"]]]);
  expect(search("tags")).toEqual([["Feedback", ["Boards & tags", "Tags"]]]);
  expect(searchSettings(settingsGroups("acme", true), "new board")[0]!.pages[0]!.settings).toEqual([{ name: "New board", id: "boards" }]);
  expect(search("cursor")).toEqual([["Connections", ["MCP & API"]]]);
  // A setting some projects don't show is a word: its full name finds its page, with nothing under it.
  expect(search("Waits for your team when")).toEqual([[expect.any(String), ["Code changes"]]]);
  expect(search("link posts")).toEqual([["Tuti AI", ["Code changes"]]]);
  // Code changes' first card, on every server with it: its settings.
  expect(search("analyse merged")).toEqual([["Tuti AI", ["Code changes", "Analyse merged pull requests"]]]);
  // The AI level, Code changes' included, is on Tuti AI › General.
  expect(search("ai model")).toEqual([["Tuti AI", ["General"]]]);
  // Answers' cards, each opened at its card; the old pages' names find it too.
  const answers = (query: string) => searchSettings(settingsGroups("acme", true), query).flatMap((group) => group.pages.map((page) => [page.href, page.settings]));
  expect(answers("where it answers")).toEqual([["/app/acme/settings/answers", [{ name: "Where it answers", id: "where" }]]]);
  expect(answers("off-limits")).toEqual([["/app/acme/settings/answers", [{ name: "Off-limits topics", id: "writing" }]]]);
  // Where it answers needs an inbox, and Websites and files a server with answers: their names find the page alone.
  expect(searchSettings(settingsGroups("acme", true, ["INBOX"]), "where it answers").flatMap((group) => group.pages.map((page) => [page.href, page.settings]))).toEqual([["/app/acme/settings/answers", []]]);
  expect(answers("websites and files")).toEqual([["/app/acme/settings/answers", []]]);
  expect(answers("add votes")).toEqual([["/app/acme/settings/answers", [{ name: "Add votes from chat", id: "votes" }]]]);
  expect(search("ai replies")).toEqual([["Tuti AI", ["Answers"]]]);
  // A group's name finds its pages.
  expect(search("help center")).toEqual([["Help center", ["Help center"]]]);
  // Not inside a word: "ai" isn't "email".
  expect(search("ai").map(([group]) => group)).not.toContain("Inbox");
  expect(search("zzqx")).toEqual([]);
  expect(search("  ")).toEqual([]);
});

test("a member's search finds only the pages they can open", () => {
  expect(search("billing", false)).toEqual([]);
  expect(search("invite", false)).toEqual([["Project", ["Team"]]]);
});
