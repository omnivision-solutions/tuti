import { configFile } from "@tuti/testkit";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";

import { HelpLink } from "./help-link";

afterEach(() => vi.unstubAllEnvs());

test("a help link opens in Tuti's own widget on Tuti's cloud, else in a new tab it names", () => {
  vi.stubEnv("APP_URL", "https://tuti.so");
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { project: "support", widgetProject: "support" } }));
  const cloud = renderToStaticMarkup(createElement(HelpLink, { page: "tuti-api/add-or-update-users", children: "Sync" }));
  expect(cloud).toContain('data-tuti-article="tuti-api/add-or-update-users"');
  expect(cloud).not.toContain("opens in a new tab");

  vi.stubEnv("APP_URL", "https://feedback.acme.example");
  const selfHosted = renderToStaticMarkup(createElement(HelpLink, { page: "tuti-api/add-or-update-users", children: "Sync" }));
  expect(selfHosted).toContain('href="https://tuti.so/support/help/tuti-api/add-or-update-users"');
  expect(selfHosted).not.toContain("data-tuti-article");
  expect(selfHosted).toContain("(opens in a new tab)");
});
