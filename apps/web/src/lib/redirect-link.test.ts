import { describe, expect, it } from "vitest";

import { missingPagePath, redirectLink, redirectPrefill } from "./redirect-link";

describe("redirectPrefill", () => {
  it("takes a path on the portal, as a redirect saves it", () => {
    expect(redirectPrefill("/help/Old-Article/")).toBe("/help/old-article");
  });

  it("ignores anything else", () => {
    for (const param of [undefined, ["/help/a", "/help/b"], "", "docs/a", "https://evil.example/docs/a", "//evil.example", "/\\evil.example", "/", "/sign-in", "/help/a?b", `/${"a".repeat(2000)}`]) {
      expect(redirectPrefill(param)).toBeNull();
    }
  });

  it("reads back what redirectLink puts in", () => {
    const link = new URL(redirectLink("acme", "/help/a&b=c"), "https://app.example");
    expect(link.pathname).toBe("/app/acme/settings/help-center");
    expect(link.hash).toBe("#redirects");
    expect(redirectPrefill(link.searchParams.get("redirect")!)).toBe("/help/a&b=c");
  });
});

describe("missingPagePath", () => {
  it("is the portal's path for a missing docs page, however the link was written", () => {
    for (const url of [
      "https://acme.tuti.example/docs/old-article",
      "https://acme.tuti.example/docs/old-article/",
      "https://acme.tuti.example/docs/old-article//?utm_source=email#billing",
      "https://acme.example/help/help/old-article",
    ]) {
      expect(missingPagePath(url)).toBe("/help/old-article");
    }
  });
});
