import { configFile } from "@tuti/testkit";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";

import { HelpLink, helpLinkProps } from "./help-link";

afterEach(() => vi.unstubAllEnvs());

test("a help link opens in Tuti's own widget on Tuti's cloud, else in a new tab it names", () => {
  vi.stubEnv("APP_URL", "https://tuti.so");
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { project: "support", widgetProject: "support" } }));
  const cloud = renderToStaticMarkup(HelpLink({ page: "tuti-api/add-or-update-users", children: "Sync" }));
  expect(cloud).toContain('data-tuti-article="tuti-api/add-or-update-users"');
  expect(cloud).not.toContain("opens in a new tab");

  vi.stubEnv("APP_URL", "https://feedback.acme.example");
  const selfHosted = renderToStaticMarkup(HelpLink({ page: "tuti-api/add-or-update-users", children: "Sync" }));
  expect(selfHosted).toContain('href="https://tuti.so/support/help/tuti-api/add-or-update-users"');
  expect(selfHosted).not.toContain("data-tuti-article");
  expect(selfHosted).toContain("(opens in a new tab)");
});

test("an icon's help link (MCP & API's API docs) says it opens a new tab only where it does", () => {
  vi.stubEnv("APP_URL", "https://tuti.so");
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { project: "support", widgetProject: "support" } }));
  expect(helpLinkProps("api-and-mcp", "API docs")).toMatchObject({ "data-tuti-article": "api-and-mcp", "aria-label": "API docs" });
  vi.stubEnv("APP_URL", "https://feedback.acme.example");
  expect(helpLinkProps("api-and-mcp", "API docs")).toMatchObject({
    href: "https://tuti.so/support/help/api-and-mcp",
    target: "_blank",
    "data-tuti-article": undefined,
    "aria-label": "API docs (opens in a new tab)",
  });
});
