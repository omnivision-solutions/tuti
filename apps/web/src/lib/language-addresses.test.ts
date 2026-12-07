import { expect, test } from "vitest";

import { isPortalPath, languageFrom, portalPathOf, preferredLanguage, splitLanguage, withLanguage } from "./language-addresses";

test("links add the language's prefix back (portalHref, usePortalHref); not to the API, Next.js's files or other sites", () => {
  expect(["/", "/help/billing", "/?tab=new", "/#top", "/sign-in?next=%2Fdocs"].map((path) => withLanguage("/de", path))).toEqual([
    "/de",
    "/de/help/billing",
    "/de?tab=new",
    "/de#top",
    "/de/sign-in?next=%2Fdocs",
  ]);
  expect(["/api/widget/live", "/_tuti/_next/x.js", "//evil.example", "https://acme.example", "#comments"].map((path) => withLanguage("/de", path))).toEqual([
    "/api/widget/live",
    "/_tuti/_next/x.js",
    "//evil.example",
    "https://acme.example",
    "#comments",
  ]);
  expect(withLanguage("", "/help")).toBe("/help");
  // Already in a language (a `next` to come back to): as it is.
  expect(["/de/help", "/fr?x=1", "/de"].map((path) => withLanguage("/de", path))).toEqual(["/de/help", "/fr?x=1", "/de"]);
});

test("a language's prefix is its code in lowercase; the headers proxy.ts sets are read only as one of those", () => {
  expect(splitLanguage("/pt-br/help")).toEqual({ code: "pt-BR", path: "/help" });
  expect(splitLanguage("/zh-cn")).toEqual({ code: "zh-CN", path: "/" });
  expect(splitLanguage("/pt-BR/docs")).toBeNull();
  expect(languageFrom(new Headers({ "x-tuti-language": "de", "x-tuti-language-prefix": "/de", "x-tuti-language-default": "en" }))).toEqual({
    language: "de",
    prefix: "/de",
    defaultLanguage: "en",
  });
  expect(languageFrom(new Headers({ "x-tuti-language": "xx", "x-tuti-language-prefix": "//evil.example", "x-tuti-language-default": "yy" }))).toEqual({
    language: null,
    prefix: "",
    defaultLanguage: null,
  });
});

test("the language a browser asks for most, of those offered: whole, else by its first part", () => {
  const offered = ["en", "de", "pt-BR", "zh-CN"] as const;
  expect(preferredLanguage("de-AT,de;q=0.9,en;q=0.8", [...offered])).toBe("de");
  expect(preferredLanguage("fr-FR, en;q=0.5, de;q=0.7", [...offered])).toBe("de");
  expect(preferredLanguage("pt", [...offered])).toBe("pt-BR");
  expect(preferredLanguage("zh-Hans-CN", [...offered])).toBe("zh-CN");
  expect(preferredLanguage("PT-br;q=0.4, en;q=0.4", [...offered])).toBe("pt-BR");
  expect(preferredLanguage("fr, *;q=0.5", [...offered])).toBeNull();
  expect(preferredLanguage("de;q=0, fr", [...offered])).toBeNull();
  expect(preferredLanguage(null, [...offered])).toBeNull();
});

test("a page's portal path (usePortalPath): the site's path and the language's prefix off, whatever the site's path is", () => {
  const acme = { base: "", slug: "acme", prefix: "/de" };
  expect(portalPathOf("/portal/acme/help/billing", acme)).toBe("/help/billing");
  expect(portalPathOf("/de/help/billing", acme)).toBe("/help/billing");
  expect(portalPathOf("/de", acme)).toBe("/");
  expect(portalPathOf("/help/de/roadmap", { ...acme, base: "/help" })).toBe("/roadmap");
  // A site's path shaped like the internal one (/portal/acme on acme's own site): the prefix comes off too.
  expect(portalPathOf("/portal/acme/de/help", { ...acme, base: "/portal/acme" })).toBe("/help");
  // In the default language nothing more comes off.
  expect(portalPathOf("/help/billing", { ...acme, prefix: "" })).toBe("/help/billing");
});

test("a path that came back over the network is gone to only if it's one of the portal's own", () => {
  for (const path of ["/", "/help/abrechnung", "/help/caf%C3%A9", "/feedback?tab=new"]) {
    expect([path, isPortalPath(path)]).toEqual([path, true]);
  }
  for (const path of ["", "docs/x", "//evil.example", "/\\evil.example", "https://evil.example/", "javascript:alert(1)", "/help/x\nSet-Cookie: a", "/ docs", "/help\\x", null, 1]) {
    expect([path, isPortalPath(path)]).toEqual([path, false]);
  }
});
