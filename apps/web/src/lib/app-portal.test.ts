import { configFile } from "@tuti/testkit";
import { afterEach, expect, test, vi } from "vitest";

import { appPortalMount, helpInWidget } from "./app-portal";

afterEach(() => vi.unstubAllEnvs());

test("Tuti's own help center can't take a path the app serves", () => {
  vi.stubEnv("APP_URL", "https://tuti.example");
  for (const slug of ["app", "api", "portal"]) {
    vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { project: slug } }));
    expect(appPortalMount(), slug).toBeNull();
  }
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { project: "help" } }));
  expect(appPortalMount()).toMatchObject({ slug: "help", path: "/help" });
  // A path another site on the domain has is fine here: the domain's proxy decides who gets it (a self-hosted server has no marketing pages).
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { project: "pricing" } }));
  expect(appPortalMount()).toMatchObject({ slug: "pricing", path: "/pricing" });
});

test("help links open in the team app's widget only where it's Tuti's own help center", () => {
  vi.stubEnv("APP_URL", "https://tuti.so");
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { project: "support", widgetProject: "support" } }));
  expect(helpInWidget()).toBe(true);
  // Another project's widget (a self-hosted server's own help), another server, or no widget: the link's page.
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { project: "support", widgetProject: "acme-help" } }));
  expect(helpInWidget()).toBe(false);
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { project: "support" } }));
  expect(helpInWidget()).toBe(false);
  vi.stubEnv("APP_URL", "https://feedback.acme.example");
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { project: "support", widgetProject: "support" } }));
  expect(helpInWidget()).toBe(false);
});
