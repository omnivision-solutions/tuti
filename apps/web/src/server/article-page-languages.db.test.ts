import { type Doc, toPlainText } from "@tuti/content";
import { prisma } from "@tuti/db";
import { translationSource } from "@tuti/jobs";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";

import { GET as markdown } from "@/app/portal/[project]/(site)/help/[slug]/md/route";
import DocsSlugPage, { generateMetadata } from "@/app/portal/[project]/(site)/help/[slug]/page";
import { generateMetadata as docsHomeMetadata } from "@/app/portal/[project]/(site)/help/page";
import { GET as llmsFull } from "@/app/portal/[project]/(site)/llms-full.txt/route";
import { GET as llms } from "@/app/portal/[project]/(site)/llms.txt/route";
import { GET as shareImage } from "@/app/portal/[project]/(site)/og/[[...path]]/route";
import { GET as sitemap } from "@/app/portal/[project]/(site)/sitemap.xml/route";
import { OnThisPage } from "@/components/on-this-page";
import { DocsArticle, DocsCollectionPage, DocsLayout } from "@/components/portal-docs";
import { portalDocsPage } from "@/lib/portal-docs-reads";
import { PREVIEW_READER_COOKIE } from "@/server/auth/portal-readers";
import { previewToken } from "@/server/auth/preview-session";
import { call } from "@/test/call";
import { createProject, onPortalHost, signUp, type TestUser } from "@/test/helpers";
import { request } from "@/test/next-headers";
import { requestContext } from "@/server/trpc/context";
import { createCaller } from "@/server/trpc/server";

import { portalAddress } from "./custom-domains";
import { shareCard } from "./share-card";
import { docsPage } from "./docs-queries";
import { createArticle, createCollection, createTab, publishArticle, reorderArticle, updateTab } from "./operations/docs";
import { updateLanguages } from "./operations/languages";

// The share card's drawing is watched (what it's asked to draw), as share-cards.db.test.ts does.
vi.mock("@/server/share-card", async (original) => {
  const actual = await original<typeof import("@/server/share-card")>();
  return { ...actual, shareCard: vi.fn(actual.shareCard) };
});

/** The portal's article page in the reader's language (docs/plan.md, Languages, L8; "A page not yet translated"). */

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
let articleId: string;
let portal: string;
const as = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });

const german: Doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Mit Karte zahlen." }] }] };

/** Billing, published; German (live) has a version the team wrote, French (live) none. */
beforeEach(async () => {
  owner = await signUp("Owner");
  project = await createProject(owner);
  onPortalHost(project.slug);
  request.headers = {};
  await call(createArticle, as(), { title: "Billing", body: "Pay by card." });
  await call(publishArticle, as(), { slug: "billing" });
  await call(updateLanguages, as(), { languages: [{ code: "de", live: true, newPages: "manual" }, { code: "fr", live: true, newPages: "manual" }] });
  ({ id: articleId } = await prisma.article.findFirstOrThrow({ where: { projectId: project.id } }));
  await prisma.articleTranslation.create({
    data: { articleId, projectId: project.id, language: "de", automatic: false, title: "Abrechnung", slug: "abrechnung", content: german, body: "Mit Karte zahlen.", publishedAt: new Date() },
  });
  portal = await portalAddress(project.slug);
});

/** A page's request at `language`'s address, as proxy.ts sends it on (null: the default language's). */
const at = (language: string | null) =>
  (request.headers = language ? { "x-tuti-language": language, "x-tuti-language-prefix": `/${language}`, "x-tuti-language-default": "en" } : { "x-tuti-language": "en", "x-tuti-language-default": "en" });
const params = (slug: string) => ({ params: Promise.resolve({ project: project.slug, slug }), searchParams: Promise.resolve({}) }) as never;

/** Every element of the article's page (DocsArticle, rendered one level) with its props. */
async function page(slug: string) {
  const element = (await DocsSlugPage(params(slug))) as ReactElement<Parameters<typeof DocsArticle>[0]>;
  const tree = await DocsArticle(element.props);
  const all: { type: unknown; props: Record<string, unknown> }[] = [];
  const walk = (node: ReactNode) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node && typeof node === "object" && "props" in node) {
      const { props } = node as ReactElement<Record<string, unknown>>;
      all.push({ type: (node as ReactElement).type, props });
      walk(props.children as ReactNode);
    }
  };
  walk(tree);
  return all;
}
const text = (node: unknown): string => (typeof node === "string" ? node : Array.isArray(node) ? node.map(text).join("") : node && typeof node === "object" && "props" in node ? text((node as ReactElement<{ children?: unknown }>).props.children) : "");

test("at a language's address an article translated there reads in its version, in that language", async () => {
  // In a collection, for its breadcrumb's step.
  await call(createCollection, as(), { name: "Payments" });
  await call(reorderArticle, as(), { slug: "billing", collection: "payments" });
  at("de");
  expect(await docsPage(project.slug, "abrechnung")).toMatchObject({ kind: "article", article: { title: "Abrechnung", language: "de", untranslated: false } });
  const elements = await page("abrechnung");
  expect(elements.find(({ type }) => type === "h1")?.props).toMatchObject({ lang: "de" });
  expect(text(elements.find(({ type }) => type === "h1")?.props.children)).toBe("Abrechnung");
  expect(toPlainText((elements.find(({ props }) => "doc" in props)?.props.doc as Doc) ?? { type: "doc" })).toContain("Mit Karte zahlen.");
  expect(elements.some(({ props }) => props.lang === "de" && text(props.children).includes("noch nicht"))).toBe(false);
  // Its text in German too, its Markdown at its German address, and its search data there.
  expect(elements.find(({ props }) => "doc" in props)?.props.lang).toBe("de");
  expect(elements.find(({ props }) => "markdownUrl" in props)?.props.markdownUrl).toBe(`${portal}/de/help/abrechnung.md`);
  const jsonLd = elements.find(({ props }) => typeof (props.dangerouslySetInnerHTML as { __html?: string } | undefined)?.__html === "string");
  const data = JSON.parse((jsonLd!.props.dangerouslySetInnerHTML as { __html: string }).__html) as { headline?: string; url?: string }[];
  expect(data[0]).toMatchObject({ headline: "Abrechnung", url: `${portal}/de/help/abrechnung` });
  // Its breadcrumb: every step at its German address.
  expect(data[1]).toMatchObject({
    "@type": "BreadcrumbList",
    itemListElement: [
      { position: 1, name: "Hilfe-Center", item: `${portal}/de/help` },
      { position: 2, name: "Payments", item: `${portal}/de/help/payments` },
      { position: 3, name: "Abrechnung", item: `${portal}/de/help/abrechnung` },
    ],
  });
});

test("not translated: the default language's version, its `lang`, and a line in the page's language saying so", async () => {
  // In a collection, for its breadcrumb's step.
  await call(createCollection, as(), { name: "Payments" });
  await call(reorderArticle, as(), { slug: "billing", collection: "payments" });
  at("fr");
  expect(await docsPage(project.slug, "billing")).toMatchObject({ kind: "article", article: { title: "Billing", language: "en", untranslated: true } });
  const elements = await page("billing");
  expect(elements.find(({ type }) => type === "h1")?.props).toMatchObject({ lang: "en" });
  // "On this page" beside it on wide screens lists its English headings: in English too.
  expect(elements.find(({ props }) => "headingsLang" in props)?.props.headingsLang).toBe("en");
  const line = elements.find(({ type, props }) => type === "p" && props.lang === "fr");
  expect(text(line?.props.children)).toContain("Cette page n'est pas encore disponible en français");
  // Its breadcrumb: the docs' and the collection's pages at their French addresses (there whether it's translated or not),
  // the article's own at the default language's, where it's canonical.
  const jsonLd = elements.find(({ props }) => typeof (props.dangerouslySetInnerHTML as { __html?: string } | undefined)?.__html === "string");
  const data = JSON.parse((jsonLd!.props.dangerouslySetInnerHTML as { __html: string }).__html) as unknown[];
  expect(data[1]).toMatchObject({
    "@type": "BreadcrumbList",
    itemListElement: [
      { position: 1, item: `${portal}/fr/help` },
      { position: 2, name: "Payments", item: `${portal}/fr/help/payments` },
      { position: 3, name: "Billing", item: `${portal}/help/billing` },
    ],
  });
});

test("a version kept up to date whose source changed but wasn't retranslated yet reads as not translated, never its old text, and hreflang and the sitemap leave it out", async () => {
  const article = await prisma.article.findUniqueOrThrow({ where: { id: articleId } });
  // Made from the text as it was: its hash is another one now.
  await prisma.articleTranslation.updateMany({ where: { articleId }, data: { automatic: true, sourceHash: "old" } });
  at("de");
  // Its German address now finds it by its German slug, but shows the English.
  expect(await docsPage(project.slug, "abrechnung")).toMatchObject({ kind: "article", article: { title: "Billing", untranslated: true } });
  // Nor do hreflang and the sitemap point at it.
  const sitemapXml = async () => (await sitemap(new Request("http://x"), { params: Promise.resolve({ project: project.slug }) })).text();
  at(null);
  expect((await generateMetadata(params("billing"))).alternates?.languages?.de).toBeUndefined();
  expect(await sitemapXml()).not.toContain(`${portal}/de/help/abrechnung`);
  // Made from the text as it is: shown again, and pointed at.
  await prisma.articleTranslation.updateMany({ where: { articleId }, data: { sourceHash: translationSource(article).hash } });
  expect((await generateMetadata(params("billing"))).alternates?.languages).toMatchObject({ de: `${portal}/de/help/abrechnung` });
  expect(await sitemapXml()).toContain(`<loc>${portal}/de/help/abrechnung</loc>`);
  at("de");
  expect(await docsPage(project.slug, "abrechnung")).toMatchObject({ kind: "article", article: { title: "Abrechnung" } });
});

test("hreflang and the canonical: the languages it's translated into, each at its own slug; not translated, the default address", async () => {
  at("de");
  const translated = await generateMetadata(params("abrechnung"));
  expect(translated.alternates).toMatchObject({
    canonical: `${portal}/de/help/abrechnung`,
    languages: { en: `${portal}/help/billing`, de: `${portal}/de/help/abrechnung`, "x-default": `${portal}/help/billing` },
  });
  expect(translated.alternates?.languages).not.toHaveProperty("fr");
  expect(translated.title).toBe("Abrechnung");
  // Its share card is made at its German address (its title translated there).
  expect(translated.openGraph?.images).toMatchObject([{ url: `${portal}/de/og/help/abrechnung` }]);
  // …and drawn there with the German title.
  vi.mocked(shareCard).mockClear();
  expect((await shareImage(new Request("http://x"), { params: Promise.resolve({ project: project.slug, path: ["docs", "abrechnung"] }) })).status).toBe(200);
  expect(vi.mocked(shareCard).mock.calls[0]?.[1]).toMatchObject({ title: "Abrechnung" });
  at("fr");
  const fallback = await generateMetadata(params("billing"));
  expect(fallback.alternates?.canonical).toBe(`${portal}/help/billing`);
  expect(fallback.openGraph?.images).toMatchObject([{ url: `${portal}/og/help/billing` }]);
  at(null);
  expect((await generateMetadata(params("billing"))).alternates?.languages).toMatchObject({ de: `${portal}/de/help/abrechnung` });
});

test("the sitemap lists an article in the languages it's translated into, each at its own slug, as alternates", async () => {
  at(null);
  const xml = await (await sitemap(new Request("http://x"), { params: Promise.resolve({ project: project.slug }) })).text();
  expect(xml).toContain(`<loc>${portal}/help/billing</loc>`);
  expect(xml).toContain(`<loc>${portal}/de/help/abrechnung</loc>`);
  expect(xml).toContain(`hreflang="de" href="${portal}/de/help/abrechnung"`);
  expect(xml).not.toContain(`${portal}/fr/help/billing`);
});

test("its Markdown and llms-full.txt: the translation at its address there, else the default language's at its own", async () => {
  at("de");
  const md = await markdown(new Request("http://x"), params("abrechnung"));
  expect(await md.text()).toContain("Mit Karte zahlen.");
  expect(md.headers.get("link")).toBe(`<${portal}/de/help/abrechnung>; rel="canonical"`);
  const full = await (await llmsFull(new Request("http://x"), { params: Promise.resolve({ project: project.slug }) })).text();
  expect(full).toContain("Mit Karte zahlen.");
  expect(full).toContain(`Source: ${portal}/de/help/abrechnung`);
  at("fr");
  const english = await (await llmsFull(new Request("http://x"), { params: Promise.resolve({ project: project.slug }) })).text();
  expect(english).toContain("Pay by card.");
  expect(english).toContain(`Source: ${portal}/help/billing`);
});

test("the docs home showing a translated article in its place: in German at its own address, its search data there too", async () => {
  // The first tab shows Billing in its place.
  const tab = await call(createTab, as(), { name: "Guides" });
  await call(updateTab, as(), { slug: tab.slug, landing: "page", landingPage: "billing" });
  at("de");
  const metadata = await docsHomeMetadata({ params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({}) } as never);
  expect(metadata.alternates).toMatchObject({ canonical: `${portal}/de/help`, languages: { en: `${portal}/help`, de: `${portal}/de/help`, "x-default": `${portal}/help` } });
  expect(metadata.openGraph?.images).toMatchObject([{ url: `${portal}/de/og/help` }]);
  // The sitemap lists it in German too, at its own address, as the alternate of the English.
  const xml = await (await sitemap(new Request("http://x"), { params: Promise.resolve({ project: project.slug }) })).text();
  expect(xml).toContain(`<loc>${portal}/de/help</loc>`);
  expect(xml).toContain(`hreflang="de" href="${portal}/de/help"`);
  // Its structured data: at the German address.
  expect((await structuredData("abrechnung", "/help"))[0]).toMatchObject({ "@type": "TechArticle", headline: "Abrechnung", url: `${portal}/de/help` });
});

/** The JSON-LD blocks Billing's page renders when shown at `path` (read at `slug`, as its page reads it). */
async function structuredData(slug: string, path: string) {
  const page = (await portalDocsPage(project.slug, slug))!;
  const tree = await DocsArticle({ project: project.slug, page, view: page.view as Parameters<typeof DocsArticle>[0]["view"], path });
  const found: unknown[] = [];
  const walk = (node: ReactNode) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node && typeof node === "object" && "props" in node) {
      const props = (node as ReactElement<Record<string, unknown>>).props;
      if (typeof (props.dangerouslySetInnerHTML as { __html?: string } | undefined)?.__html === "string") found.push(JSON.parse((props.dangerouslySetInnerHTML as { __html: string }).__html));
      walk(props.children as ReactNode);
    }
  };
  walk(tree);
  return found.flat();
}

test("a title the share card's fonts can't draw (Japanese) keeps the default language's card", async () => {
  await call(updateLanguages, as(), { languages: [{ code: "de", live: true, newPages: "manual" }, { code: "fr", live: true, newPages: "manual" }, { code: "ja", live: true, newPages: "manual" }] });
  await prisma.articleTranslation.create({ data: { articleId, projectId: project.id, language: "ja", automatic: false, title: "請求について", slug: "seikyu", content: german, body: "x", publishedAt: new Date() } });
  at("ja");
  const metadata = await generateMetadata(params("seikyu"));
  expect(metadata.alternates?.canonical).toBe(`${portal}/ja/help/seikyu`);
  expect(metadata.openGraph?.images).toMatchObject([{ url: `${portal}/og/help/billing` }]);
});

test("a tab other than the docs home showing a translated article in its place: in German at its own address (canonical, hreflang, structured data), in the sitemap too", async () => {
  // Guides is the first tab (the docs home); Help, the second, shows Billing (in its collection) in its place.
  await call(createTab, as(), { name: "Guides" });
  const help = await call(createTab, as(), { name: "Help" });
  const collection = await call(createCollection, as(), { name: "Payments", tab: help.slug });
  await call(reorderArticle, as(), { slug: "billing", collection: collection.slug });
  await call(updateTab, as(), { slug: help.slug, landing: "page", landingPage: "billing" });
  at("de");
  const metadata = await generateMetadata(params(help.slug));
  expect(metadata.alternates).toMatchObject({
    canonical: `${portal}/de/help/${help.slug}`,
    languages: { en: `${portal}/help/${help.slug}`, de: `${portal}/de/help/${help.slug}`, "x-default": `${portal}/help/${help.slug}` },
  });
  // Its structured data: at the tab's German address.
  expect((await structuredData("abrechnung", `/help/${help.slug}`)).find((block) => (block as { "@type"?: string })["@type"] === "TechArticle")).toMatchObject({ "@type": "TechArticle", headline: "Abrechnung", url: `${portal}/de/help/${help.slug}` });
  at(null);
  const xml = await (await sitemap(new Request("http://x"), { params: Promise.resolve({ project: project.slug }) })).text();
  expect(xml).toContain(`<loc>${portal}/de/help/${help.slug}</loc>`);
});

test("the team's preview of a language not live yet: its Markdown's canonical is the default language's, as its page's is", async () => {
  await call(updateLanguages, as(), { languages: [{ code: "de", live: false, newPages: "manual" }, { code: "fr", live: true, newPages: "manual" }] });
  at("de");
  // Not the team's preview: a language that isn't live is none of theirs.
  expect((await markdown(new Request("http://x"), params("abrechnung"))).status).toBe(404);
  request.cookie = `${PREVIEW_READER_COOKIE}=${previewToken(project.id, owner.id)}`;
  try {
    const md = await markdown(new Request("http://x"), params("abrechnung"));
    expect(md.headers.get("link")).toBe(`<${portal}/help/billing>; rel="canonical"`);
  } finally {
    request.cookie = "";
  }
});

test("\"On this page\" lists an article's headings that have text: one left empty isn't a section, and alone with one other there's no outline to list", async () => {
  const heading = (text: string) => ({ type: "heading", attrs: { level: 2 }, ...(text && { content: [{ type: "text", text }] }) });
  const sections = async (title: string, ...headings: string[]) => {
    const { slug } = await call(createArticle, as(), { title, content: { type: "doc", content: headings.map(heading) } });
    await call(publishArticle, as(), { slug });
    at(null);
    return (await page(slug)).find(({ props }) => "headingsLang" in props)?.props.headings;
  };
  expect(await sections("Cards", "Paying", "", "Refunds")).toEqual([
    { id: "paying", text: "Paying", level: 2 },
    { id: "refunds", text: "Refunds", level: 2 },
  ]);
  expect(await sections("Invoices", "Paying", "")).toEqual([{ id: "paying", text: "Paying", level: 2 }]);
});

test("\"On this page\" beside an article on wide screens: its list of headings in the article's text's language", async () => {
  const headings = [
    { id: "einrichtung", text: "Einrichtung", level: 2 },
    { id: "abrechnung", text: "Abrechnung", level: 2 },
  ] as Parameters<typeof OnThisPage>[0]["headings"];
  const layout = (await DocsLayout({ tree: null, current: null, headings, headingsLang: "de", children: null })) as ReactElement;
  const found: ReactElement[] = [];
  const walk = (node: ReactNode) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object" || !("props" in node)) return;
    const element = node as ReactElement<{ children?: ReactNode }>;
    if (element.type === OnThisPage) found.push(element);
    walk(element.props.children);
  };
  walk(layout);
  expect(found).toHaveLength(1);
  expect(renderToStaticMarkup(found[0]!)).toContain('<ul lang="de"');
  expect(renderToStaticMarkup(createElement(OnThisPage, { headings, lang: "en" }))).toContain('<ul lang="en"');
});

test("an article's structured breadcrumb names the steps above it in the page's language, at that language's addresses, translated or not", async () => {
  const collection = await call(createCollection, as(), { name: "Payments" });
  await call(reorderArticle, as(), { slug: "billing", collection: collection.slug });
  // Spanish too, with no version: its word for the docs differs from English's (French's doesn't).
  await call(updateLanguages, as(), {
    languages: [
      { code: "de", live: true, newPages: "manual" },
      { code: "fr", live: true, newPages: "manual" },
      { code: "es", live: true, newPages: "manual" },
    ],
  });
  const breadcrumb = async (slug: string) =>
    (
      (await structuredData(slug, "/help/billing")).find((block) => (block as { "@type"?: string })["@type"] === "BreadcrumbList") as {
        itemListElement: { name: string; item: string }[];
      }
    )
      .itemListElement.map(({ name, item }) => [name, item])
      // The steps above the article (its own step follows whether it's translated, tested above).
      .slice(0, -1);
  // Translated (German) or not (Spanish), the docs' and the collection's pages are there at the language's address, in its words.
  at("de");
  expect(await breadcrumb("abrechnung")).toEqual([
    ["Hilfe-Center", `${portal}/de/help`],
    ["Payments", `${portal}/de/help/${collection.slug}`],
  ]);
  at("es");
  expect(await breadcrumb("billing")).toEqual([
    ["Centro de ayuda", `${portal}/es/help`],
    ["Payments", `${portal}/es/help/${collection.slug}`],
  ]);
});

test("the docs' tree toggle without JavaScript (its <noscript> summary) is in the page's language, from the layout itself, for every docs page", async () => {
  const summary = async () => {
    const found: string[] = [];
    const walk = (node: ReactNode) => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== "object" || !("props" in node)) return;
      const element = node as ReactElement<{ children?: ReactNode }>;
      if (element.type === "summary") found.push(text(element.props.children));
      walk(element.props.children);
    };
    // No caller passes it: an API reference's page, the tabs' overview and an article's all render the layout so.
    walk((await DocsLayout({ tree: null, current: null, children: null })) as ReactElement);
    return found;
  };
  at("de");
  expect(await summary()).toEqual(["Hilfe-Center durchstöbern"]);
  at(null);
  expect(await summary()).toEqual(["Browse the help center"]);
});

test("a collection's page at a language's address: its structured breadcrumb in that language, at its addresses there", async () => {
  const collection = await call(createCollection, as(), { name: "Payments" });
  await call(reorderArticle, as(), { slug: "billing", collection: collection.slug });
  at("de");
  const element = (await DocsSlugPage(params(collection.slug))) as ReactElement<Parameters<typeof DocsCollectionPage>[0]>;
  const found: string[] = [];
  const walk = (node: ReactNode) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node && typeof node === "object" && "props" in node) {
      const { props } = node as ReactElement<Record<string, unknown>>;
      const html = (props.dangerouslySetInnerHTML as { __html?: string } | undefined)?.__html;
      if (typeof html === "string") found.push(html);
      walk(props.children as ReactNode);
    }
  };
  walk(await DocsCollectionPage(element.props));
  expect(JSON.parse(found[0]!)).toMatchObject({
    "@type": "BreadcrumbList",
    itemListElement: [
      { position: 1, name: "Hilfe-Center", item: `${portal}/de/help` },
      { position: 2, name: "Payments", item: `${portal}/de/help/${collection.slug}` },
    ],
  });
});

test("the docs pages' titles (and the home's default description) are in the page's language", async () => {
  const collection = await call(createCollection, as(), { name: "Payments" });
  await call(reorderArticle, as(), { slug: "billing", collection: collection.slug });
  const home = (q?: string) => docsHomeMetadata({ params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve(q ? { q } : {}) } as never);
  at("de");
  expect((await generateMetadata(params(collection.slug))).title).toBe("Payments · Hilfe-Center");
  expect(await home()).toMatchObject({ title: "Hilfe-Center", description: "Anleitungen und Antworten auf häufige Fragen." });
  expect((await home("karte")).title).toBe("Ergebnisse für „karte“ · Hilfe-Center");
  // A tab's page too.
  await call(createTab, as(), { name: "Guides" });
  await call(createTab, as(), { name: "API" });
  await call(createCollection, as(), { name: "Endpoints", tab: "api" });
  await call(createArticle, as(), { title: "Keys", body: "Use a key.", collection: "endpoints" });
  await call(publishArticle, as(), { slug: "keys" });
  expect((await generateMetadata(params("api"))).title).toBe("API · Hilfe-Center");
  // A locked article's (for signed-in readers only, shown locked to the rest).
  await prisma.article.update({ where: { id: articleId }, data: { access: "SIGNED_IN", noAccess: "LOCK" } });
  expect((await generateMetadata(params("abrechnung"))).title).toBe("Abrechnung · Hilfe-Center");
  await prisma.article.update({ where: { id: articleId }, data: { access: "INHERIT", noAccess: "INHERIT" } });
  // The default language's address: English.
  at(null);
  expect((await generateMetadata(params(collection.slug))).title).toBe("Payments · Help center");
});


test("llms.txt and the widget's lists name it by its German title at the German address, llms.txt linking its German Markdown", async () => {
  at("de");
  const index = await (await llms(new Request("http://x"), { params: Promise.resolve({ project: project.slug }) })).text();
  expect(index).toContain(`[Abrechnung](${portal}/de/help/abrechnung.md)`);
  // The widget's Help center and Home's suggested articles (read once, so it's suggested), marked as German.
  await prisma.articleViewDay.create({ data: { articleId, day: new Date(), views: 1 } });
  const reader = createCaller(await requestContext(new Headers({ host: request.host })));
  const [docs, home] = await Promise.all([reader.widget.docs({ project: project.slug }), reader.widget.home({ project: project.slug, docs: true })]);
  expect((docs.view as { docs: { uncollected: unknown[] } }).docs.uncollected).toEqual([{ slug: "billing", title: "Abrechnung", lang: "de", own: "abrechnung" }]);
  expect(home.suggested).toEqual([{ slug: "billing", title: "Abrechnung", lang: "de" }]);
  at("fr");
  expect(await (await llms(new Request("http://x"), { params: Promise.resolve({ project: project.slug }) })).text()).toContain(`[Billing](${portal}/fr/help/billing.md)`);
});
