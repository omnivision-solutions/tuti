import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

// Its imports reach the server's settings.
vi.stubEnv("APP_URL", "https://tuti.example");
vi.stubEnv("PORTAL_URL_TEMPLATE", "https://{project}.tuti.example");
const { AnswerSources } = await import("./docs-answer");
const { TeamLanguageContext } = await import("./portal-look");

test("a source opening on its own page links only a web page's address; any other scheme is its title as text", () => {
  const sources = [
    { slug: "reference/create-a-post", title: "Create a post (POST /posts)", url: "https://acme.example/docs/reference/create-a-post" },
    { slug: "reference/evil", title: "Evil", url: "javascript:alert(document.cookie)" },
    { slug: "reference/data", title: "Data", url: "data:text/html,<script>alert(1)</script>" },
  ];
  const html = renderToStaticMarkup(createElement(AnswerSources, { sources, href: () => null }));
  expect(html).toContain('<a href="https://acme.example/docs/reference/create-a-post" target="_blank" rel="noopener noreferrer"');
  expect(html).not.toContain("javascript:");
  expect(html).not.toContain("data:");
  expect(html).toContain('<span class="break-words">Evil</span>');
  expect(html).toContain('<span class="break-words">Data</span>');
});

test("a website's page opens at its own address in a new tab, saying so with its host (in the reader's language, not the page's), wherever the answer is; a file reads as a file, not a link; an article as before", () => {
  const sources = [
    { slug: "billing", title: "Billing", url: "https://acme.tuti.example/docs/billing" },
    { slug: "https://www.acme.example/pricing", title: "Pricing", url: "https://www.acme.example:8443/pricing", kind: "website" as const, language: "de" },
    { slug: "handbook.pdf", title: "handbook.pdf", url: null, kind: "file" as const, language: "de" },
  ];
  for (const href of [undefined, (slug: string) => `/widget/docs/${slug}`]) {
    const [article, page, file] = renderToStaticMarkup(createElement(AnswerSources, { sources, href })).split("<li>").slice(1);
    expect(article).toMatch(/^<a [^>]*href="(\/docs|\/widget\/docs)\/billing">Billing<\/a>/);
    expect(page).toContain('<a href="https://www.acme.example:8443/pricing" target="_blank" rel="noopener noreferrer"');
    expect(page).toMatch(/Pricing<span [^>]*> acme\.example<svg[^>]*aria-hidden[^>]*>.*<span lang="en" class="sr-only"> \(opens in a new tab\)<\/span>/);
    expect(file).not.toContain("<a ");
    expect(file).toMatch(/<svg[^>]*aria-hidden[^>]*>.*<span lang="en" class="sr-only">File <\/span>handbook\.pdf<\/span>/);
    expect(page + file).not.toContain("/docs/https");
  }
});

test("each source's title is marked with its own language: a translation's, else the team's default", () => {
  const sources = [
    { slug: "abrechnung", title: "Abrechnung", url: null, language: "de" },
    { slug: "setup", title: "Setup", url: null },
  ];
  const html = renderToStaticMarkup(createElement(TeamLanguageContext.Provider, { value: "en" }, createElement(AnswerSources, { sources })));
  expect(html).toContain('<span lang="de" class="break-words">Abrechnung</span>');
  expect(html).toContain('<span lang="en" class="break-words">Setup</span>');
});
