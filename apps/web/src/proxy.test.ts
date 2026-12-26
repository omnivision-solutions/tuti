import { channel } from "node:diagnostics_channel";

import { prisma } from "@tuti/db";
import { configFile } from "@tuti/testkit";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { config, proxy } from "./proxy";
import type { PortalLanguages } from "./server/language-addresses";

// The team's redirects and the portal's languages, as a test sets them (with the database: portal-redirects.db.test.ts,
// language-addresses.db.test.ts); the team's preview is a request with the preview cookie set to "team".
const portal = vi.hoisted(() => ({ rules: new Map<string, string>(), languages: null as PortalLanguages | null, visitor: "public", pages: new Set<string>(), imported: new Map<string, string>(), off: [] as string[] }));
// The products the project has switched off (Project.productsOff), as a test sets them.
vi.mock("@/server/portal-products", () => ({ productsOffAt: async () => portal.off }));
vi.mock("@/server/portal-redirects", async () => {
  const { redirectKey } = await import("@/lib/portal-redirects");
  // An import's (imported-redirects.db.test.ts): only the help center's tests below set any.
  return {
    redirectFor: async (_slug: string, path: string) => portal.rules.get(redirectKey(path)) ?? null,
    importedRedirect: async (_slug: string, path: string) => portal.imported.get(redirectKey(path)) ?? null,
    hasImportedRedirects: async () => portal.imported.size > 0,
  };
});
// /help/api/<operation> is an API operation's page (with the database: language-addresses.db.test.ts).
// An offline language's article found by its own slug: with the database (language-addresses.db.test.ts); here, the same path.
vi.mock("@/server/language-addresses", () => ({
  portalLanguages: async () => portal.languages,
  inDefaultLanguage: async (_slug: string, _code: string, path: string) => path,
}));
// Offline: every portal is public here (private portals: portal-access.db.test.ts).
vi.mock("@/server/auth/portal-readers", () => ({
  portalVisitor: async () => portal.visitor,
  previewTokenFor: async () => false,
  teamPreview: async (_slug: string, _headers: Headers, preview?: string) => preview === "team",
  PREVIEW_READER_COOKIE: "tuti_preview_reader",
  WIDGET_READER_COOKIE: "tuti_widget_reader",
}));
// /help/billing is an article's page; any other /help/<slug>, a tab's or collection's (see findable.db.test.ts). A help center
// page hides a team's rule from its address only where a test names it (portal.pages; with the database: portal-redirects.db.test.ts).
vi.mock("@/server/docs-queries", () => ({
  isArticleSlug: async (_project: string, slug: string) => slug === "billing",
  isHelpCenterSlug: async (_project: string, slug: string) => portal.pages.has(slug),
  isShownReference: async (_project: string, slug: string) => slug === "api",
}));
// Nobody's signed in either (loading sessions loads the auth config, which needs a server's settings).
vi.mock("@/server/session", () => ({}));
// No portal is under a path of a site, or has an address of its own, here (see site-mount.db.test.ts).
vi.mock("@/server/custom-domains", async (original) => {
  const { portalUrl } = await import("@/lib/hosts");
  return { ...(await original<typeof import("@/server/custom-domains")>()), siteMount: async () => null, portalAddress: async (slug: string) => portalUrl(slug) };
});

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("APP_URL", "https://tuti.example");
  vi.stubEnv("PORTAL_URL_TEMPLATE", "https://{project}.tuti.example");
});
afterEach(() => {
  vi.unstubAllEnvs();
  portal.rules.clear();
  portal.languages = null;
  portal.visitor = "public";
  portal.off = [];
  portal.pages.clear();
});

const request = (host: string, path: string) =>
  new NextRequest(`http://${host}${path}`, { headers: { host } });

test("health checks pass on any host, e.g. from inside the container", async () => {
  expect((await proxy(request("localhost:3000", "/api/health"))).status).toBe(200);
});

test("other paths on unknown hosts are still 404", async () => {
  expect((await proxy(request("localhost:3000", "/"))).status).toBe(404);
  expect((await proxy(request("localhost:3000", "/api/auth/get-session"))).status).toBe(404);
});

test("a portal's host serves the API as the app's own", async () => {
  expect((await proxy(request("acme.tuti.example", "/api/v1/posts"))).headers.get("x-middleware-rewrite")).toBeNull();
});

test("other sites may frame a portal's /widget, the app its other pages (Customize's preview), and nobody the app", async () => {
  const framing = async (host: string, path: string) => (await proxy(request(host, path))).headers.get("content-security-policy");
  expect(await framing("acme.tuti.example", "/widget")).toBeNull();
  expect(await framing("acme.tuti.example", "/feedback/ideas")).toBe("frame-ancestors https://tuti.example");
  expect(await framing("acme.tuti.example", "/sign-in")).toBe("frame-ancestors https://tuti.example");
  expect((await proxy(request("acme.tuti.example", "/feedback/ideas"))).headers.get("x-frame-options")).toBeNull();
  expect(await framing("tuti.example", "/widget")).toBe("frame-ancestors 'none'");
  expect(await framing("tuti.example", "/app/acme")).toBe("frame-ancestors 'none'");
});

test("an article's .md URL is served by its Markdown route", async () => {
  const rewrite = async (path: string) => (await proxy(request("acme.tuti.example", path))).headers.get("x-middleware-rewrite");
  expect(await rewrite("/help/inviting-your-team.md")).toBe("http://acme.tuti.example/portal/acme/help/inviting-your-team/md");
  expect(await rewrite("/help/inviting-your-team")).toBe("http://acme.tuti.example/portal/acme/help/inviting-your-team");
  expect(await rewrite("/llms.txt")).toBe("http://acme.tuti.example/portal/acme/llms.txt");
});

test("a post's .md URL, or its page asked for as Markdown, is served by its Markdown route; browsers get the page", async () => {
  const served = async (accept: string | null, path: string) => {
    const response = await proxy(new NextRequest(`http://acme.tuti.example${path}`, { headers: { host: "acme.tuti.example", ...(accept && { accept }) } }));
    return [response.headers.get("x-middleware-rewrite")?.replace("http://acme.tuti.example/portal/acme", ""), response.headers.get("vary")];
  };
  expect(await served(null, "/feedback/ideas/dark-mode-1.md")).toEqual(["/feedback/ideas/dark-mode-1/md", null]);
  expect(await served("text/markdown", "/feedback/ideas/dark-mode-1")).toEqual(["/feedback/ideas/dark-mode-1/md", "Accept"]);
  const browser = "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8";
  expect(await served(browser, "/feedback/ideas/dark-mode-1")).toEqual(["/feedback/ideas/dark-mode-1", "Accept"]);
  // A board's page has no Markdown.
  expect(await served("text/markdown", "/feedback/ideas")).toEqual(["/feedback/ideas", null]);
});

test("keeping articles' pages is off without a config file: made each time, with nothing asked of the database for it, nor any request listened to", async () => {
  const asked = vi.spyOn(prisma, "$queryRawUnsafe");
  for (let i = 0; i < 3; i++) {
    const response = await proxy(new NextRequest("http://acme.tuti.example/help/billing", { headers: { host: "acme.tuti.example", "sec-fetch-dest": "document" } }));
    expect(response.headers.get("x-middleware-rewrite")).toBe("http://acme.tuti.example/portal/acme/help/billing");
  }
  expect(asked).not.toHaveBeenCalled();
  expect(channel("http.server.request.start").hasSubscribers).toBe(false);
});

test("an article's page asked for as Markdown (an AI agent's Accept header) is served by its Markdown route; browsers get the page", async () => {
  const served = async (accept: string | null, path = "/help/billing", method = "GET") => {
    const response = await proxy(new NextRequest(`http://acme.tuti.example${path}`, { method, headers: { host: "acme.tuti.example", ...(accept && { accept }) } }));
    return [response.headers.get("x-middleware-rewrite")?.replace("http://acme.tuti.example/portal/acme", ""), response.headers.get("vary")];
  };
  for (const accept of ["text/markdown", "text/markdown, text/html", "text/html;q=0.5, text/markdown", "text/markdown;q=0.9, */*;q=0.8", "TEXT/Markdown"]) {
    expect(await served(accept)).toEqual(["/help/billing/md", "Accept"]);
  }
  const browser = "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8";
  for (const accept of [browser, "*/*", null, "text/html, text/markdown;q=0.9", "text/markdown;q=0", "text/*, text/markdown;q=0.5"]) {
    expect(await served(accept)).toEqual(["/help/billing", "Accept"]);
  }
  // Only an article's page: not a tab's or collection's, /help, the .md (already Markdown), nor a form posted to the page.
  expect(await served("text/markdown", "/help/getting-started")).toEqual(["/help/getting-started", "Accept"]);
  expect(await served("text/markdown", "/help")).toEqual(["/help", null]);
  expect(await served("text/markdown", "/help/billing.md")).toEqual(["/help/billing/md", null]);
  expect(await served("text/markdown", "/help/billing", "POST")).toEqual(["/help/billing", "Accept"]);
});

test("an API operation's .md URL, or its page asked for as Markdown, is served by its Markdown route; browsers get the page", async () => {
  const served = async (accept: string | null, path: string, method = "GET") => {
    const response = await proxy(new NextRequest(`http://acme.tuti.example${path}`, { method, headers: { host: "acme.tuti.example", ...(accept && { accept }) } }));
    return [response.headers.get("x-middleware-rewrite")?.replace("http://acme.tuti.example/portal/acme", ""), response.headers.get("vary")];
  };
  expect(await served(null, "/help/api/create-a-post.md")).toEqual(["/help/api/create-a-post/md", null]);
  expect(await served("text/markdown", "/help/api/create-a-post")).toEqual(["/help/api/create-a-post/md", "Accept"]);
  expect(await served("text/html,*/*;q=0.8", "/help/api/create-a-post")).toEqual(["/help/api/create-a-post", "Accept"]);
  // Not Try it's requests, posted under the page's address.
  expect(await served("text/markdown", "/help/api/create-a-post/try", "POST")).toEqual(["/help/api/create-a-post/try", null]);
});

test("a changelog entry's .md URL and its page asked for as Markdown are served by its Markdown route; browsers get the page", async () => {
  const served = async (accept: string | null, path: string, method = "GET") => {
    const response = await proxy(new NextRequest(`http://acme.tuti.example${path}`, { method, headers: { host: "acme.tuti.example", ...(accept && { accept }) } }));
    return [response.headers.get("x-middleware-rewrite")?.replace("http://acme.tuti.example/portal/acme", ""), response.headers.get("vary")];
  };
  expect(await served(null, "/changelog/dark-mode-2.md")).toEqual(["/changelog/dark-mode-2/md", null]);
  expect(await served("text/markdown", "/changelog/dark-mode-2")).toEqual(["/changelog/dark-mode-2/md", "Accept"]);
  expect(await served("text/html,*/*;q=0.8", "/changelog/dark-mode-2")).toEqual(["/changelog/dark-mode-2", "Accept"]);
  expect(await served("text/markdown", "/changelog/dark-mode-2", "POST")).toEqual(["/changelog/dark-mode-2", "Accept"]);
  // Its old address, its number, too: the route redirects it to its slug's.
  expect(await served(null, "/changelog/12.md")).toEqual(["/changelog/12/md", null]);
  expect(await served("text/markdown", "/changelog/12")).toEqual(["/changelog/12/md", "Accept"]);
  // Not the changelog's other pages.
  for (const path of ["/changelog", "/changelog/page/2", "/changelog/rss.xml", "/changelog/subscription"]) {
    expect(await served("text/markdown", path), path).toEqual([path, null]);
  }
  for (const path of ["/changelog/page.md", "/changelog/subscription.md"]) {
    expect(await served(null, path), path).toEqual([path, null]);
  }
});

test("an off product's pages, files and Markdown are the portal's page not found (ST37); the other products' and the rest still answer", async () => {
  const served = async (path: string) =>
    (await proxy(new NextRequest(`http://acme.tuti.example${path}`, { headers: { host: "acme.tuti.example", accept: "text/markdown" } }))).headers
      .get("x-middleware-rewrite")
      ?.replace("http://acme.tuti.example/portal/acme", "");
  const pages = {
    FEEDBACK: ["/feedback", "/feedback/ideas", "/feedback/ideas/12-dark-mode", "/feedback/ideas/12-dark-mode.md", "/roadmap"],
    CHANGELOG: ["/changelog", "/changelog/page/2", "/changelog/12", "/changelog/12.md", "/changelog/rss.xml"],
    HELP_CENTER: ["/help", "/help/billing", "/help/billing.md", "/help/api/create-post", "/llms-full.txt"],
  };
  // Everyone's: the home, signing in, the account, the site-wide files, and the changelog's subscription (its emails' unsubscribe links).
  const always = ["/", "/sign-in", "/account", "/llms.txt", "/sitemap.xml", "/changelog/subscription", "/changelog/subscription/unsubscribe"];
  for (const [product, paths] of Object.entries(pages)) {
    portal.off = [product];
    for (const path of paths) {
      expect(await served(path), path).toBe("/_off");
    }
    for (const path of [...always, ...Object.values(pages).flat().filter((other) => !paths.includes(other))]) {
      expect(await served(path), `${path} with ${product} off`).not.toBe("/_off");
    }
  }
  // Under a live language's prefix too.
  portal.languages = { default: "en", live: ["de"], stored: ["de"], sendVisitors: false };
  portal.off = ["CHANGELOG"];
  expect(await served("/de/changelog")).toBe("/_off");
});

test("“Preview as a reader”: only a portal page's own ?preview=signed-out asks for it, never a header the request sends", async () => {
  const preview = async (path: string, headers: Record<string, string> = {}) =>
    (await proxy(new NextRequest(`http://acme.tuti.example${path}`, { headers: { host: "acme.tuti.example", ...headers } }))).headers.get(
      "x-middleware-request-x-tuti-preview",
    );
  expect(await preview("/help/billing?preview=signed-out")).toBe("signed-out");
  expect(await preview("/help/billing")).toBe("");
  expect(await preview("/help/billing?preview=yes", { "x-tuti-preview": "signed-out" })).toBe("");
});

test("the widget's panel: its page's own request says so, never another page's, whatever the request sends", async () => {
  const panel = async (path: string, headers: Record<string, string> = {}) =>
    (await proxy(new NextRequest(`http://acme.tuti.example${path}`, { headers: { host: "acme.tuti.example", ...headers } }))).headers.get(
      "x-middleware-request-x-tuti-widget",
    );
  expect(await panel("/widget?tab=feedback")).toBe("1");
  expect(await panel("/feedback/ideas")).toBe("");
  expect(await panel("/feedback/ideas", { "x-tuti-widget": "1" })).toBe("");
});

test("Customize's preview: a portal page with its param (kept on the links it follows) or framed, never a header the request sends", async () => {
  const customizing = async (path: string, headers: Record<string, string> = {}) =>
    (await proxy(new NextRequest(`http://acme.tuti.example${path}`, { headers: { host: "acme.tuti.example", ...headers } }))).headers.get(
      "x-middleware-request-x-tuti-customize",
    );
  expect(await customizing("/help?customize=1")).toBe("1");
  expect(await customizing("/help", { "sec-fetch-dest": "iframe" })).toBe("1");
  expect(await customizing("/help")).toBe("");
  expect(await customizing("/help", { "x-tuti-customize": "1" })).toBe("");
});

test("a public portal's help center and changelog, read signed out, are the same for everyone: said on the response, and the page gets no cookie but the language's", async () => {
  const asked = async (path: string, cookie = "", { host = "acme.tuti.example", method = "GET", ...headers }: Record<string, string> = {}) => {
    const response = await proxy(new NextRequest(`http://${host}${path}`, { method, headers: { host, ...(cookie && { cookie }), ...headers } }));
    return { same: response.headers.get("x-tuti-same-for-everyone"), cookie: response.headers.get("x-middleware-request-cookie") };
  };
  expect(await asked("/help/billing")).toEqual({ same: "1", cookie: null });
  expect(await asked("/help/billing", "tuti_reader=someone; _ga=1")).toEqual({ same: "1", cookie: null });
  expect(await asked("/changelog", "tuti_reader=someone; _ga=1; tuti_language=de")).toEqual({ same: "1", cookie: "tuti_language=de" });

  // Someone's: signed in, whatever the cookie (one Tuti doesn't have yet too). It reaches the page.
  for (const cookie of ["tuti.session_token=x", "__Secure-tuti.session_token=x", "tuti_widget_reader=x", "tuti_preview_reader=x", "tuti_new=x"]) {
    expect(await asked("/help/billing", cookie)).toEqual({ same: null, cookie });
  }
  // Pages with a guest's own posts on them, what an address says, a form's answer, the app, and a header the request sends.
  for (const path of ["/feedback/ideas", "/roadmap", "/account", "/widget", "/help?q=words", "/helpful"]) {
    expect((await asked(path, "", { "x-tuti-same-for-everyone": "1" })).same, path).toBeNull();
  }
  expect((await asked("/help/billing", "", { method: "POST" })).same).toBeNull();
  expect((await asked("/app/acme/inbox", "", { host: "tuti.example", "x-tuti-same-for-everyone": "1" })).same).toBeNull();
  // A private portal's reader.
  portal.visitor = "allowed";
  expect((await asked("/help/billing")).same).toBeNull();
});

test("Tuti's own portal under its path on the app's domain (tuti.example/help/…), and nothing else of the app's", async () => {
  const response = (path: string) => proxy(request("tuti.example", path));
  const rewrite = async (path: string) => (await response(path)).headers.get("x-middleware-rewrite");
  // Off unless a project is named.
  expect(await rewrite("/help/help")).toBeNull();
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { project: "help" } }));
  expect(await rewrite("/help/help/getting-started")).toBe("http://tuti.example/portal/help/help/getting-started");
  expect(await rewrite("/help/help/getting-started.md")).toBe("http://tuti.example/portal/help/help/getting-started/md");
  expect(await rewrite("/help")).toBe("http://tuti.example/portal/help");
  expect(await rewrite("/help/feedback/ideas")).toBe("http://tuti.example/portal/help/feedback/ideas");
  expect((await response("/help/roadmap")).headers.get("x-middleware-request-x-tuti-base")).toBe("/help");
  // Its sign-in is the app's own auth API, under the path.
  expect(await rewrite("/help/api/auth/get-session")).toBe("http://tuti.example/api/auth/get-session");
  for (const path of ["/", "/app/auth/sign-in", "/app/acme", "/helpx", "/feedback/ideas", "/widget"]) {
    expect(await rewrite(path)).toBeNull();
  }
  // Its slug may be a reserved one: help.tuti.example is its portal.
  expect(await rewrite("/")).toBeNull();
  expect((await proxy(request("help.tuti.example", "/widget"))).headers.get("x-middleware-rewrite")).toBe("http://help.tuti.example/portal/help/widget");
});

test("the app's help center moved from /docs to /help-center (ST4): old addresses go on for good, on the app's host only", async () => {
  const location = async (host: string, path: string) => {
    const response = await proxy(request(host, path));
    return `${response.status} ${response.headers.get("location")}`;
  };
  expect(await location("tuti.example", "/app/acme/docs")).toBe("308 https://tuti.example/app/acme/help-center");
  expect(await location("tuti.example", "/app/acme/docs/references/api/settings?tab=2")).toBe("308 https://tuti.example/app/acme/help-center/references/api/settings?tab=2");
  expect(await location("tuti.example", "/app/acme/docsx")).not.toMatch(/^30/);
  // A portal's own /app/<x>/docs (a site whose portal is under /app) is the portal's, never the app's help center.
  expect(await location("acme.tuti.example", "/app/kb/docs/billing")).not.toContain("help-center");
});

test("Tuti's own portal moved from /help to /support (ST35): either path goes to wherever the config file puts it", async () => {
  const redirect = async (path: string) => {
    const response = await proxy(request("tuti.example", path));
    return `${response.status} ${response.headers.get("location")}`;
  };
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { project: "support" } }));
  // Not kept by browsers either way: the config file decides where the portal is.
  expect((await proxy(request("tuti.example", "/help/roadmap"))).headers.get("cache-control")).toBe("no-store");
  // Every old address, for good: the same page under /support (languages, Markdown copies and the query too).
  expect(await redirect("/help")).toBe("308 https://tuti.example/support");
  expect(await redirect("/help/de/help/getting-started.md?x=1")).toBe("308 https://tuti.example/support/de/help/getting-started.md?x=1");
  expect(await redirect("/help/roadmap")).toBe("308 https://tuti.example/support/roadmap");
  // Its help center's old address goes on to /help under /support (ST6), and that's its page: no way round.
  expect(await redirect("/support/docs/getting-started?x=1")).toBe("308 https://tuti.example/support/help/getting-started?x=1");
  expect(await redirect("/help/docs/getting-started")).toBe("308 https://tuti.example/support/docs/getting-started");
  expect((await proxy(request("tuti.example", "/support/help/getting-started"))).headers.get("x-middleware-rewrite")).toBe(
    "http://tuti.example/portal/support/help/getting-started",
  );
  expect(await redirect("/helpx")).not.toMatch(/^30/);
  // Before the project's renamed (the config file still says help), links to /support go back there, for now.
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { project: "help" } }));
  expect(await redirect("/support/changelog")).toBe("307 https://tuti.example/help/changelog");
  expect((await proxy(request("tuti.example", "/support/changelog"))).headers.get("cache-control")).toBe("no-store");
  expect(await redirect("/supportx")).not.toMatch(/^30/);
  // Another server's own portal keeps both paths to itself.
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { project: "acme" } }));
  expect(await redirect("/help/help")).not.toMatch(/^30/);
});

describe("the help center at /help, and its old address, /docs (docs/plan.md ST6)", () => {
  /** Where a visit goes: the portal's page it renders, or "<status> <location>". */
  const where = async (path: string, method = "GET") => {
    const response = await proxy(new NextRequest(`http://acme.tuti.example${path}`, { method, headers: { host: "acme.tuti.example" } }));
    const rewrite = response.headers.get("x-middleware-rewrite");
    return rewrite ? rewrite.replace("http://acme.tuti.example/portal/acme", "") || "/" : `${response.status} ${response.headers.get("location")}`;
  };

  test("every /docs address goes on to its /help one for good: in a language, a Markdown copy, Try it, with the query", async () => {
    portal.languages = { default: "en", live: ["de"], stored: ["de"], sendVisitors: false };
    expect(await where("/docs")).toBe("308 https://acme.tuti.example/help");
    expect(await where("/docs/billing/?ref=mail")).toBe("308 https://acme.tuti.example/help/billing/?ref=mail");
    expect(await where("/docs/billing.md")).toBe("308 https://acme.tuti.example/help/billing.md");
    expect(await where("/de/docs/billing")).toBe("308 https://acme.tuti.example/de/help/billing");
    expect(await where("/docs/api/create-a-post/try", "POST")).toBe("308 https://acme.tuti.example/help/api/create-a-post/try");
    // Not a path that only starts the same, or has docs further in.
    expect(await where("/docsx")).toBe("/docsx");
    expect(await where("/feedback/docs")).toBe("/feedback/docs");
    expect(await where("/help/billing")).toBe("/help/billing");
  });

  test("a team's rule from a /docs address goes first, and a rule's target at /docs goes straight to its /help address", async () => {
    portal.rules.set("/docs/billing", "/help/payments");
    portal.rules.set("/docs/refunds", "/docs/payments?from=old");
    portal.rules.set("/kb", "/docs/payments");
    expect(await where("/docs/billing")).toBe("308 https://acme.tuti.example/help/payments");
    expect(await where("/docs/refunds")).toBe("308 https://acme.tuti.example/help/payments?from=old");
    expect(await where("/kb")).toBe("308 https://acme.tuti.example/help/payments");
  });

  test("a help center page wins over a rule saved from its address; one under /help with no page still applies, and none goes round", async () => {
    portal.pages.add("billing");
    portal.rules.set("/help/billing", "/help/payments");
    portal.rules.set("/help/billing.md", "/help/payments.md");
    portal.rules.set("/help", "/feedback");
    portal.rules.set("/help/api/create-a-post", "/help/payments");
    portal.rules.set("/help/articles/42-refunds", "/help/payments");
    portal.rules.set("/help/kb", "/help/payments");
    // An old help center's /help/old sent to /docs/old, which is /help/old now: no rule there, the page (a 404).
    portal.rules.set("/help/old", "/docs/old");
    expect(await where("/help/billing")).toBe("/help/billing");
    expect(await where("/help/billing.md")).toBe("/help/billing/md");
    expect(await where("/help")).toBe("/help");
    expect(await where("/help/api/create-a-post")).toBe("/help/api/create-a-post");
    expect(await where("/help/articles/42-refunds")).toBe("308 https://acme.tuti.example/help/payments");
    expect(await where("/help/kb")).toBe("308 https://acme.tuti.example/help/payments");
    expect(await where("/help/old")).toBe("/help/old");
    expect(await where("/docs/old")).toBe("308 https://acme.tuti.example/help/old");
  });

  test("an import's /help/<slug>, and a live language's rule under /help, apply where the help center has no page", async () => {
    portal.languages = { default: "en", live: ["de"], stored: ["de"], sendVisitors: false };
    portal.pages.add("billing");
    portal.imported.set("/help/billing-faq", "/docs/billing");
    portal.imported.set("/help/billing", "/help/payments");
    portal.rules.set("/de/help/rechnung-alt", "/de/help/abrechnung");
    portal.rules.set("/de/help/billing", "/de/help/payments");
    try {
      expect(await where("/help/billing-faq")).toBe("308 https://acme.tuti.example/help/billing");
      expect(await where("/help/billing")).toBe("/help/billing");
      expect(await where("/de/help/rechnung-alt")).toBe("308 https://acme.tuti.example/de/help/abrechnung");
      expect(await where("/de/help/billing")).toBe("/help/billing");
      // Nor does the rule without the prefix, which the page hides there too.
      portal.rules.delete("/de/help/billing");
      portal.rules.set("/help/billing", "/help/payments");
      expect(await where("/de/help/billing")).toBe("/help/billing");
    } finally {
      portal.imported.clear();
    }
  });

  test("the blanket redirect isn't kept by browsers: a rule the team saves from a /docs address later still applies", async () => {
    const response = await proxy(new NextRequest("http://acme.tuti.example/docs/plans", { headers: { host: "acme.tuti.example" } }));
    expect([response.status, response.headers.get("cache-control")]).toEqual([308, "no-store"]);
  });
});

test("Next.js's files are served under /_tuti on every host (a team's site forwards that with its portal)", async () => {
  for (const host of ["tuti.example", "acme.tuti.example", "localhost:3000"]) {
    expect((await proxy(request(host, "/_tuti/_next/static/chunks/app.js"))).headers.get("x-middleware-rewrite")).toBe(`http://${host}/_next/static/chunks/app.js`);
  }
});

describe("language addresses (docs/plan.md, Languages: L3)", () => {
  beforeEach(() => {
    // German live, French offline (stored), Spanish never added.
    portal.languages = { default: "en", live: ["de"], stored: ["de", "fr"], sendVisitors: false };
  });
  const visit = (path: string, init: { method?: string; cookie?: string } = {}) =>
    proxy(new NextRequest(`http://acme.tuti.example${path}`, { method: init.method, headers: { host: "acme.tuti.example", ...(init.cookie && { cookie: init.cookie }) } }));
  /** Where a visit goes: "<page it renders> <language> <prefix>", or "<status> <location>". */
  const where = async (path: string, init: { method?: string; cookie?: string } = {}) => {
    const response = await visit(path, init);
    const rewrite = response.headers.get("x-middleware-rewrite");
    return rewrite
      ? `${rewrite.replace("http://acme.tuti.example/portal/acme", "") || "/"} ${response.headers.get("x-middleware-request-x-tuti-language")} ${response.headers.get("x-middleware-request-x-tuti-language-prefix") || "-"}`
      : `${response.status} ${response.headers.get("location")}`;
  };

  test("a live language's prefix comes off the path and the pages get the language (as a site's path), its home, Markdown and llms.txt too", async () => {
    expect(await where("/de/help/billing")).toBe("/help/billing de /de");
    expect(await where("/de")).toBe("/ de /de");
    expect(await where("/de/")).toBe("/ de /de");
    expect(await where("/de/help/billing.md")).toBe("/help/billing/md de /de");
    expect(await where("/de/llms.txt")).toBe("/llms.txt de /de");
    expect(await where("/de/feedback/ideas", { method: "POST" })).toBe("/feedback/ideas de /de");
    // The default language's addresses: its code, no prefix. A request can't say its own.
    expect(await where("/help/billing")).toBe("/help/billing en -");
    const spoofed = await proxy(new NextRequest("http://acme.tuti.example/help", { headers: { host: "acme.tuti.example", "x-tuti-language": "de", "x-tuti-language-prefix": "/de" } }));
    expect(spoofed.headers.get("x-middleware-request-x-tuti-language-prefix")).toBe("");
    // The default language too, for what's still in it under another's address (teamLanguage).
    expect((await visit("/de/help")).headers.get("x-middleware-request-x-tuti-language-default")).toBe("en");
    // Only a whole first segment, lowercase: /dex and /DE are paths of their own.
    expect(await where("/dex/help")).toBe("/dex/help en -");
    expect(await where("/DE/help")).toBe("/DE/help en -");
  });

  test("a private portal sends a visitor to sign in in the page's language, to come back to the page in it", async () => {
    portal.visitor = "refused";
    expect(await where("/de/feedback/ideas?sort=new")).toBe(`307 https://acme.tuti.example/de/sign-in?next=${encodeURIComponent("/de/feedback/ideas?sort=new")}`);
    // A language's home too: without `next`, signing in by SSO, "Continue as" or an emailed link ends on / (the default's).
    expect(await where("/de")).toBe(`307 https://acme.tuti.example/de/sign-in?next=${encodeURIComponent("/de")}`);
    expect(await where("/")).toBe("307 https://acme.tuti.example/sign-in");
    expect(await where("/feedback")).toBe(`307 https://acme.tuti.example/sign-in?next=${encodeURIComponent("/feedback")}`);
    expect(await where("/de/sign-in")).toBe("/sign-in de /de");
  });

  test("the team's redirects under a live language's prefix are skipped only where the path without it is the portal's own", async () => {
    // A help center page (under /help, only one that's there is the portal's own).
    portal.pages.add("billing");
    portal.rules.set("/de", "/feedback");
    portal.rules.set("/de/help/billing", "/help/payments");
    portal.rules.set("/de/llms.txt", "/help");
    portal.rules.set("/de/articles/123-abrechnung", "/de/help/billing");
    portal.rules.set("/de/help/api/create-a-post", "/help");
    portal.rules.set("/de/help/billing/refunds", "/help/billing");
    // An API operation's page and its Markdown are the portal's own too; an old help center's path of the same shape isn't.
    expect(await where("/de/help/api/create-a-post")).toBe("/help/api/create-a-post de /de");
    expect(await where("/de/help/billing/refunds")).toBe("308 https://acme.tuti.example/help/billing");
    expect(await where("/de")).toBe("/ de /de");
    expect(await where("/de/help/billing")).toBe("/help/billing de /de");
    expect(await where("/de/llms.txt")).toBe("/llms.txt de /de");
    // An imported old address still redirects, as it is.
    expect(await where("/de/articles/123-abrechnung")).toBe("308 https://acme.tuti.example/de/help/billing");
  });

  test("a prefixed path with no rule of its own takes the rule of the path without the prefix, a portal path getting the prefix back", async () => {
    portal.rules.set("/help/billing", "/help/payments?from=old");
    portal.rules.set("/kb", "/");
    portal.rules.set("/pricing", "https://acme.example/pricing");
    portal.rules.set("/hc/fr", "/fr/help");
    portal.rules.set("/de/kb", "/help/kb");
    expect(await where("/de/help/billing")).toBe("308 https://acme.tuti.example/de/help/payments?from=old");
    expect(await where("/de/kb")).toBe("308 https://acme.tuti.example/help/kb");
    expect(await where("/de/hc/fr")).toBe("308 https://acme.tuti.example/fr/help");
    // A whole address, or one already in a language, as it is.
    expect(await where("/de/pricing")).toBe("308 https://acme.example/pricing");
    expect(await where("/kb")).toBe("308 https://acme.tuti.example/");
  });

  test("a rule never sends an address back to itself, through a live language's prefix or an offline one's", async () => {
    // The rule /de/help/billing takes from /help/billing is already in German: no rule there, the page itself, served.
    portal.rules.set("/help/billing", "/de/help/billing");
    expect(await where("/de/help/billing")).toBe("/help/billing de /de");
    expect(await where("/HELP/billing/")).toBe("308 https://acme.tuti.example/de/help/billing");
    // To French while it's offline, which would go back to /help/payments: the page itself.
    portal.rules.set("/help/payments", "/fr/help/payments?from=old");
    expect(await where("/help/payments")).toBe("/help/payments en -");
    expect(await where("/fr/help/payments")).toBe("307 https://acme.tuti.example/help/payments");
    // Taken under German too, its chain (/fr/help/payments → /help/payments → /fr/help/payments) goes round: the page.
    expect(await where("/de/help/payments")).toBe("/help/payments de /de");
    // An exact rule under an offline prefix to its own page in the default language, which /help/kb sends back: the page itself.
    portal.rules.set("/fr/kb", "/kb");
    portal.rules.set("/kb", "/fr/kb");
    expect(await where("/kb")).toBe("/kb en -");
    // Followed as requests go, /fr/kb's own rule leads round too: it's skipped, and French being offline sends it to /kb.
    expect(await where("/fr/kb")).toBe("307 https://acme.tuti.example/kb");
    // Round in more steps, through French while it's offline: /kb2 → /fr/legacy → /legacy → /fr/kb2 → /kb2. Every address on
    // the circle shows its page, and so does one leading into it.
    portal.rules.set("/kb2", "/fr/legacy");
    portal.rules.set("/legacy", "/fr/kb2");
    portal.rules.set("/old-kb", "/kb2");
    expect(await where("/kb2")).toBe("/kb2 en -");
    expect(await where("/legacy")).toBe("/legacy en -");
    expect(await where("/fr/legacy")).toBe("307 https://acme.tuti.example/legacy");
    expect(await where("/old-kb")).toBe("/old-kb en -");
    // Round only once a skipped rule's address goes on to the default language's: /a → /fr/fr/a → /fr/a → /fr/b → /b → /fr/fr/a.
    // Asked for anywhere on it, no circle: /a and /b show their pages; the French ones go to the default's.
    portal.rules.set("/a", "/fr/fr/a");
    portal.rules.set("/fr/a", "/fr/b");
    portal.rules.set("/b", "/fr/fr/a");
    expect(await where("/a")).toBe("/a en -");
    expect(await where("/b")).toBe("/b en -");
    expect(await where("/fr/a")).toBe("307 https://acme.tuti.example/a");
    expect(await where("/fr/fr/a")).toBe("307 https://acme.tuti.example/fr/a");
    expect(await where("/fr/b")).toBe("307 https://acme.tuti.example/b");
    // Followed as requests go: an offline language's address with an exact rule of its own takes that rule, not the default
    // language's address, so /kb3 → /fr/kb3 → /help/invoices is no circle.
    portal.rules.set("/kb3", "/fr/kb3");
    portal.rules.set("/fr/kb3", "/help/invoices");
    expect(await where("/kb3")).toBe("308 https://acme.tuti.example/fr/kb3");
    expect(await where("/fr/kb3")).toBe("308 https://acme.tuti.example/help/invoices");
    // A circle longer than the 20 addresses followed (21 rules through French, offline: 42 addresses) counts as one too.
    for (let i = 0; i < 21; i++) {
      portal.rules.set(`/long${i}`, `/fr/long${(i + 1) % 21}`);
    }
    expect(await where("/long0")).toBe("/long0 en -");
    expect(await where("/long20")).toBe("/long20 en -");
    // Once French is live, the rule to it goes on.
    portal.languages = { default: "en", live: ["de", "fr"], stored: ["de", "fr"], sendVisitors: false };
    expect(await where("/help/payments")).toBe("308 https://acme.tuti.example/fr/help/payments?from=old");
  });

  test("an offline, removed or never added language's prefix goes to the same page in the default language, for now (307), never a 404", async () => {
    for (const [path, to] of [
      ["/fr/help/billing?q=1", "/help/billing?q=1"],
      ["/fr", "/"],
      ["/es/changelog/12", "/changelog/12"],
      ["/en/roadmap", "/roadmap"],
      ["/pt-br/feedback", "/feedback"],
    ]) {
      const response = await visit(path!);
      expect([response.status, response.headers.get("location"), response.headers.get("cache-control")], path).toEqual([307, `https://acme.tuti.example${to}`, "no-store"]);
    }
    // Forms posted there are the default language's.
    expect(await where("/fr/feedback/ideas", { method: "POST" })).toBe("/feedback/ideas en -");
    // A language that goes offline sends its live addresses away too.
    portal.languages = { default: "en", live: [], stored: ["de", "fr"], sendVisitors: false };
    expect(await where("/de/help/billing")).toBe("307 https://acme.tuti.example/help/billing");
  });

  test("the team's exact rules come before an offline language's prefix; a rule's target in an offline language goes on to the default's", async () => {
    portal.rules.set("/fr/articles/42-facturation", "/fr/help/billing");
    portal.rules.set("/fr/help/billing", "/help/payments");
    expect(await where("/fr/articles/42-facturation")).toBe("308 https://acme.tuti.example/fr/help/billing");
    expect(await where("/fr/help/billing")).toBe("308 https://acme.tuti.example/help/payments");
    portal.rules.clear();
    expect(await where("/fr/help/billing")).toBe("307 https://acme.tuti.example/help/billing");
  });

  test("the team's preview of an offline language they have serves its pages, never kept by a shared cache; not of one they don't have", async () => {
    expect(await where("/fr/help/billing", { cookie: "tuti_preview_reader=team" })).toBe("/help/billing fr /fr");
    // Not even a route's own public caching (llms.txt's): a cache keeping it would serve it to readers in place of the redirect.
    expect((await visit("/fr/llms.txt", { cookie: "tuti_preview_reader=team" })).headers.get("cache-control")).toBe("private, no-store");
    expect((await visit("/de/llms.txt")).headers.get("cache-control")).toBeNull();
    expect(await where("/es/help/billing", { cookie: "tuti_preview_reader=team" })).toBe("307 https://acme.tuti.example/help/billing");
  });

  test("Send visitors to their language: a first visit to the home goes to the live language the browser asks for, kept as its choice", async () => {
    const home = (path: string, headers: Record<string, string> = {}) =>
      proxy(new NextRequest(`http://acme.tuti.example${path}`, { headers: { host: "acme.tuti.example", ...headers } }));
    // A page the browser loads itself, as it says (Sec-Fetch-*).
    const browser = { "accept-language": "de-DE,de;q=0.9,en;q=0.8", "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" };
    // Off by default.
    expect((await home("/", browser)).headers.get("x-middleware-rewrite")).toBeTruthy();
    portal.languages = { default: "en", live: ["de"], stored: ["de", "fr"], sendVisitors: true };
    const sent = await home("/?ref=ad", browser);
    expect([sent.status, sent.headers.get("location"), sent.headers.get("cache-control")]).toEqual([307, "https://acme.tuti.example/de?ref=ad", "no-store"]);
    expect(sent.cookies.get("tuti_language")?.value).toBe("de");
    // Not once this browser has a language (chosen, or sent before), not other pages, not for the default language or one
    // that isn't live (French), nor in Customize's preview.
    expect((await home("/", { ...browser, cookie: "tuti_language=en" })).headers.get("x-middleware-rewrite")).toBeTruthy();
    expect((await home("/roadmap", browser)).headers.get("x-middleware-rewrite")).toBeTruthy();
    expect((await home("/", { ...browser, "accept-language": "en-GB,de;q=0.5" })).headers.get("x-middleware-rewrite")).toBeTruthy();
    expect((await home("/", { ...browser, "accept-language": "fr" })).headers.get("x-middleware-rewrite")).toBeTruthy();
    expect((await home("/", { ...browser, "sec-fetch-dest": "iframe" })).headers.get("x-middleware-rewrite")).toBeTruthy();
    expect((await home("/de", browser)).headers.get("x-middleware-request-x-tuti-language")).toBe("de");
    // Only a page the browser says it loads (either header will do): not the router's prefetches or client navigations
    // (fetches: empty, cors), nor a request that says neither (no redirect, no cookie).
    const accept = { "accept-language": browser["accept-language"] };
    expect((await home("/", { ...accept, "sec-fetch-dest": "document" })).status).toBe(307);
    expect((await home("/", { ...accept, "sec-fetch-mode": "navigate" })).status).toBe(307);
    for (const router of [{ "sec-fetch-dest": "empty", "sec-fetch-mode": "cors" }, { "sec-fetch-dest": "empty", "sec-fetch-mode": "same-origin" }, {}] as Record<string, string>[]) {
      const response = await home("/", { ...accept, ...router });
      expect([response.headers.get("x-middleware-rewrite"), response.cookies.get("tuti_language")], JSON.stringify(router)).toEqual(["http://acme.tuti.example/portal/acme", undefined]);
    }
  });

  test("a portal with no other languages: its prefixes, its default.s own too, go to the default language.s page", async () => {
    portal.languages = { default: "de", live: [], stored: [], sendVisitors: false };
    expect(await where("/help")).toBe("/help de -");
    expect(await where("/de/help")).toBe("307 https://acme.tuti.example/help");
  });
});

test("the portal language's headers are only ever the proxy's: a request's own are dropped on the API, on any host", async () => {
  const forged = { "x-tuti-language": "de", "x-tuti-language-prefix": "/de", "x-tuti-language-default": "de", "x-tuti-page-language": "de" };
  for (const host of ["acme.tuti.example", "tuti.example"]) {
    for (const path of ["/api/trpc/portalFiles.llmsFull", "/api/auth/sign-in/magic-link"]) {
      const response = await proxy(new NextRequest(`http://${host}${path}`, { headers: { host, ...forged } }));
      // Next.js passes on exactly the headers the proxy lists.
      const passed = response.headers.get("x-middleware-override-headers")?.split(",") ?? [];
      expect(passed.filter((name) => name.startsWith("x-tuti-")), `${host}${path}`).toEqual(["x-tuti-page-language"]);
    }
  }
});

test("a portal's page and the widget set the docs reader's cookie when the browser has none; one it has stays, and feeds and files set none", async () => {
  const page = (path: string, headers: Record<string, string>) => proxy(new NextRequest(`http://acme.tuti.example${path}`, { headers: { host: "acme.tuti.example", ...headers } }));
  const set = (response: Response) => response.headers.getSetCookie().find((cookie) => cookie.startsWith("tuti_reader="));
  const portal = set(await page("/help", { "sec-fetch-dest": "document" }));
  expect(portal).toMatch(/^tuti_reader=[0-9a-f-]{36}; /);
  expect(portal).toMatch(/SameSite=lax/i);
  expect(portal).not.toMatch(/Partitioned/i);
  // The widget, framed on a customer's site: SameSite=None, partitioned.
  const widget = set(await page("/widget", { "sec-fetch-dest": "iframe" }));
  expect(widget).toMatch(/SameSite=none/i);
  expect(widget).toMatch(/Partitioned/i);
  expect(widget).toMatch(/Secure/i);
  // Already theirs: left alone.
  expect(set(await page("/help", { "sec-fetch-dest": "document", cookie: "tuti_reader=00000000-0000-4000-8000-000000000001" }))).toBeUndefined();
  // Where it's set, no shared cache keeps the page.
  expect((await page("/help", { "sec-fetch-dest": "document" })).headers.get("cache-control")).toBe("private");
  // A page whose slug has a dot in it is a page: it gets one.
  for (const dotted of ["/help/v2.1", "/help/node.js"]) {
    expect(set(await page(dotted, { "sec-fetch-dest": "document" })), dotted).toMatch(/^tuti_reader=/);
  }
  // A router fetch: none.
  expect(set(await page("/help", { "sec-fetch-dest": "empty" }))).toBeUndefined();
  // A file opened as a document (typed in, or a link followed), whose response caches may keep: none either.
  for (const file of ["/robots.txt", "/sitemap.xml", "/changelog/rss.xml", "/llms.txt", "/llms-full.txt", "/help/billing.md", "/og/help/billing"]) {
    expect(set(await page(file, { "sec-fetch-dest": "document" })), file).toBeUndefined();
  }
});

test("what anyone may post to skips the proxy, so Next.js doesn't read its whole body before the route's own limit", () => {
  const runs = (path: string) => unstable_doesMiddlewareMatch({ config, url: `https://tuti.example${path}` });
  const receivers = ["/api/github/webhook", "/api/stripe/webhook", "/api/appsumo/webhook", "/api/slack/interactivity", "/api/email/events", "/api/email/events/ses", "/api/email/events/postshiba", "/api/inbound/email", "/api/inbound/email/postshiba", "/api/license/refresh"];
  expect(receivers.filter(runs)).toEqual([]);
  // Only those: the rest of the API, and anything under them, still goes through it.
  expect(["/api/trpc/posts.list", "/api/github/callback", "/api/github/webhook/x", "/api/auth/sign-in/email", "/b/ideas"].every(runs)).toBe(true);
});
