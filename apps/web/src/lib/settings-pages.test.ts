import type { Product } from "@tuti/db";
import { afterEach, expect, test, vi } from "vitest";

import { settingsGroups } from "./settings-pages";

afterEach(() => {
  vi.unstubAllEnvs();
});

const menu = (admin: boolean, productsOff: Product[] = []) => settingsGroups("acme", admin, productsOff).map((group) => [group.title, ...group.pages.map((page) => page.title)]);

test("Settings' menu: Project, each product, Tuti AI and Connections, pages to merge in the group they'll merge into; a member sees only Team", () => {
  // AI with Code changes: an OpenRouter key.
  vi.stubEnv("OPENAI_API_KEY", "sk-or-v1-test");
  vi.stubEnv("OPENAI_BASE_URL", "");
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "tuti.email.example");
  expect(menu(true)).toEqual([
    ["Project", "General", "Team", "Billing", "Languages", "User data"],
    ["Portal & widget", "Branding", "Navigation", "Widget", "Address", "Access & sign-in"],
    ["Inbox", "General", "Email", "Workflows"],
    ["Feedback", "General", "Boards & tags"],
    ["Changelog", "Changelog"],
    ["Help center", "Help center"],
    ["Tuti AI", "General", "AI replies", "AI answers", "Code changes", "Screenshots"],
    ["Connections", "Integrations", "MCP & API", "Import & export"],
  ]);
  expect(menu(false)).toEqual([["Project", "Team"]]);
  // /settings opens the first page: General, or a member's only one.
  expect(settingsGroups("acme", true)[0]!.pages[0]!.href).toBe("/app/acme/settings/general");
  expect(settingsGroups("acme", false)[0]!.pages[0]!.href).toBe("/app/acme/settings/team");
});

test("a server that takes no email has no Email page in the Inbox's group", () => {
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "");
  expect(menu(true).find(([title]) => title === "Inbox")).toEqual(["Inbox", "General", "Workflows"]);
});

test("without AI on the server, AI replies and Code changes leave the menu; AI answers, Changelog and Screenshots stay", () => {
  vi.stubEnv("OPENAI_API_KEY", "");
  const groups = Object.fromEntries(menu(true).map(([title, ...pages]) => [title, pages]));
  expect(groups["Tuti AI"]).toEqual(["General", "AI answers", "Screenshots"]);
  // Its covers need no AI.
  expect(groups.Changelog).toEqual(["Changelog"]);
});

test("an off product's group goes from the menu, with its pages elsewhere (Inbox's AI replies); the rest stays", () => {
  vi.stubEnv("OPENAI_API_KEY", "sk-or-v1-test");
  vi.stubEnv("OPENAI_BASE_URL", "");
  expect(menu(true, ["INBOX", "FEEDBACK", "CHANGELOG", "HELP_CENTER"]).map(([title]) => title)).toEqual(["Project", "Portal & widget", "Tuti AI", "Connections"]);
  expect(Object.fromEntries(menu(true, ["INBOX"]).map(([title, ...pages]) => [title, pages]))["Tuti AI"]).toEqual(["General", "AI answers", "Code changes", "Screenshots"]);
  // Languages stays, its search without the Inbox card's settings.
  const languages = (off: Product[]) => settingsGroups("acme", true, off)[0]!.pages.find((page) => page.title === "Languages")!.settings.map((setting) => setting.name);
  expect(languages([])).toContain("Team language");
  expect(languages(["INBOX"])).not.toContain("Team language");
  // Help center's Old addresses are on Address while it's off: its search finds them there.
  const address = (off: Product[]) => settingsGroups("acme", true, off)[1]!.pages.find((page) => page.title === "Address")!.settings;
  expect(address([])).not.toContainEqual({ name: "Old addresses", id: "redirects" });
  expect(address(["HELP_CENTER"])).toContainEqual({ name: "Old addresses", id: "redirects" });
});

test("every page in the menu has words for its search", () => {
  vi.stubEnv("OPENAI_API_KEY", "sk-or-v1-test");
  vi.stubEnv("OPENAI_BASE_URL", "");
  const missing = settingsGroups("acme", true).flatMap((group) => group.pages.filter((page) => page.words.length === 0).map((page) => page.title));
  expect(missing).toEqual([]);
});
