import { prisma } from "@tuti/db";
import { handlers, languageTranslationsDone, queueStaleLabels } from "@tuti/jobs";
import { type ModelFake, startModelFake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { PAGE_LANGUAGE_HEADER } from "@/lib/language-addresses";
import { requestContext } from "@/server/trpc/context";
import { createCaller } from "@/server/trpc/server";
import { call } from "@/test/call";
import { createProject, onPortalHost, signUp, type TestUser } from "@/test/helpers";

import { updateBranding } from "./operations/branding";
import { updateGlossary } from "./operations/glossary";
import { getNavigationTranslations, updateNavigationTranslation } from "./operations/label-translations";
import { retranslateLanguage, updateLanguages } from "./operations/languages";

/** The navigation's translations (docs/plan.md, Languages, L15): the header's, footer's and docs sidebar's link labels. */

let model: ModelFake;
beforeAll(async () => {
  model = await startModelFake();
});
afterAll(() => model.close());

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
beforeEach(async () => {
  for (const [name, value] of Object.entries(model.env)) {
    vi.stubEnv(name, value);
  }
  vi.stubEnv("TUTI_CONFIG", "");
  owner = await signUp("Owner");
  project = await createProject(owner);
  // Its first board out of the way, so the links are the only labels translated.
  await prisma.board.deleteMany({ where: { projectId: project.id } });
});
afterEach(async () => {
  await languageTranslationsDone();
  vi.unstubAllEnvs();
  model.requests.length = 0;
  model.done();
});

const as = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
const log = { info: () => {}, warn: () => {} };
const labelsReply = (segments: Record<string, string>) => JSON.stringify({ segments });
const link = (label: string) => ({ label, url: `https://example.com/${label.toLowerCase()}` });
const german = (live = false) => call(updateLanguages, as(), { languages: [{ code: "de", live }] });
const stored = async () => (await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { navigationTranslations: true } })).navigationTranslations;
const translations = async () => (await call(getNavigationTranslations, as(), {})).translations;

test("links' labels are translated into a language kept up to date, each once; a new or renamed one is translated, one gone leaves", async () => {
  await german();
  model.reply(labelsReply({ "0.n": "Preise", "1.n": "Status" }));
  await call(updateBranding, as(), { headerLinks: [link("Pricing"), link("Status")], footerLinks: [link("Pricing")] });
  await languageTranslationsDone();
  expect(await translations()).toEqual([
    {
      language: "de",
      texts: [
        { text: "Pricing", translation: "Preise" },
        { text: "Status", translation: "Status" },
      ],
      keepUpToDate: true,
    },
  ]);
  // Only the new one is sent.
  model.reply(labelsReply({ "0.n": "Blog" }));
  await call(updateBranding, as(), { headerLinks: [link("Pricing")], sidebarLinks: [link("Blog")] });
  await languageTranslationsDone();
  expect(String(model.requests.at(-1)!.messages.at(-1)!.content)).not.toContain("Pricing");
  expect(await stored()).toEqual({ de: { auto: true, texts: { Pricing: "Preise", Blog: "Blog" } } });
});

test("a link labelled like an object's own property (\"constructor\") is translated and read as any other", async () => {
  await call(updateLanguages, as(), { languages: [{ code: "de" }, { code: "fr", newPages: "manual" }] });
  model.reply(labelsReply({ "0.n": "Preise" }));
  await call(updateBranding, as(), { headerLinks: [link("Pricing")] });
  await languageTranslationsDone();
  // German has an entry now: labels it hasn't translated yet are still sent, never taken for ones it has.
  model.reply(labelsReply({ "0.n": "Konstruktor", "1.n": "Als Text" }));
  await call(updateBranding, as(), { headerLinks: [link("Pricing"), link("constructor"), link("toString")] });
  await languageTranslationsDone();
  expect(await stored()).toMatchObject({ de: { auto: true, texts: { Pricing: "Preise", constructor: "Konstruktor", toString: "Als Text" } } });
  // French, the team's, with one label: the others read as not translated.
  await call(updateNavigationTranslation, as(), { language: "fr", keepUpToDate: false, texts: { Pricing: "Tarifs" } });
  expect((await call(getNavigationTranslations, as(), {})).translations[1]).toEqual({
    language: "fr",
    texts: [
      { text: "Pricing", translation: "Tarifs" },
      { text: "constructor", translation: null },
      { text: "toString", translation: null },
    ],
    keepUpToDate: false,
  });
});

test("a change to the footer's links alone, or the docs sidebar's alone, has them translated too", async () => {
  await german();
  model.reply(labelsReply({ "0.n": "Datenschutz" }));
  await call(updateBranding, as(), { footerLinks: [link("Privacy")] });
  await languageTranslationsDone();
  expect(await stored()).toEqual({ de: { auto: true, texts: { Privacy: "Datenschutz" } } });
  model.reply(labelsReply({ "0.n": "Anleitungen" }));
  await call(updateBranding, as(), { sidebarLinks: [link("Guides")] });
  await languageTranslationsDone();
  expect(await stored()).toEqual({ de: { auto: true, texts: { Privacy: "Datenschutz", Guides: "Anleitungen" } } });
});

test("no links, or a language the team writes: nothing translated, nor claimed by the retry job", async () => {
  await call(updateLanguages, as(), { languages: [{ code: "de", newPages: "manual" }] });
  await call(updateBranding, as(), { headerLinks: [link("Pricing")] });
  await languageTranslationsDone();
  expect(await stored()).toEqual({});
  expect(await queueStaleLabels()).toBe(0);
  expect(await translations()).toEqual([{ language: "de", texts: [{ text: "Pricing", translation: null }], keepUpToDate: false }]);
});

test("links written another way are found by the retry job; Retranslate and a glossary change make them again; a removed language's go", async () => {
  await german();
  await prisma.project.update({ where: { id: project.id }, data: { headerLinks: [link("Board"), link("Pricing")] } });
  model.reply(labelsReply({ "0.n": "Board", "1.n": "Preise" }));
  await handlers.retryArticleTranslations({}, log);
  await languageTranslationsDone();
  expect(await stored()).toEqual({ de: { auto: true, texts: { Board: "Board", Pricing: "Preise" } } });
  model.reply(labelsReply({ "0.n": "Brett", "1.n": "Preisliste" }));
  await call(retranslateLanguage, as(), { code: "de" });
  await languageTranslationsDone();
  expect(await stored()).toEqual({ de: { auto: true, texts: { Board: "Brett", Pricing: "Preisliste" } } });
  // Only the one using the changed term is sent again.
  model.reply(labelsReply({ "0.n": "Tafel" }));
  await call(updateGlossary, as(), { terms: [{ term: "Board", translations: { de: "Tafel" } }] });
  await languageTranslationsDone();
  expect(await stored()).toEqual({ de: { auto: true, texts: { Board: "Tafel", Pricing: "Preisliste" } } });
  await call(updateLanguages, as(), { languages: [] });
  expect(await stored()).toEqual({});
});

test("the team's own labels in a language: never replaced, a new link's shown as written there; kept up to date again, translated anew", async () => {
  await call(updateLanguages, as(), { languages: [{ code: "de", newPages: "manual" }] });
  await call(updateBranding, as(), { headerLinks: [link("Pricing"), link("Status")] });
  expect(await call(updateNavigationTranslation, as(), { language: "de", keepUpToDate: false, texts: { Pricing: "Preise", Status: "", Nowhere: "Nirgends" } })).toEqual({
    language: "de",
    texts: [
      { text: "Pricing", translation: "Preise" },
      { text: "Status", translation: null },
    ],
    keepUpToDate: false,
  });
  await call(updateBranding, as(), { headerLinks: [link("Pricing"), link("Status"), link("Blog")] });
  await languageTranslationsDone();
  expect(await stored()).toEqual({ de: { auto: false, texts: { Pricing: "Preise" } } });
  await expect(call(updateNavigationTranslation, as(), { language: "fr", keepUpToDate: false, texts: {} })).rejects.toMatchObject({ status: 400 });
  // A translation longer than its label (as the AI may make one) is kept as the team's.
  const long = "Kontaktieren Sie unser Kundenerfolgsteam heute";
  expect((await call(updateNavigationTranslation, as(), { language: "de", keepUpToDate: false, texts: { Pricing: long } })).texts[0]).toEqual({ text: "Pricing", translation: long });
  model.reply(labelsReply({ "0.n": "Preisliste", "1.n": "Status", "2.n": "Blog" }));
  await call(updateNavigationTranslation, as(), { language: "de", keepUpToDate: true });
  await languageTranslationsDone();
  expect(await stored()).toEqual({ de: { auto: true, texts: { Pricing: "Preisliste", Status: "Status", Blog: "Blog" } } });
});

test("the team's own labels saved in part: those left out stay, an empty one is taken out, texts left out entirely change none", async () => {
  await call(updateLanguages, as(), { languages: [{ code: "de", newPages: "manual" }] });
  await call(updateBranding, as(), { headerLinks: [link("Pricing"), link("Status"), link("Blog")] });
  await call(updateNavigationTranslation, as(), { language: "de", keepUpToDate: false, texts: { Pricing: "Preise", Status: "Statusseite" } });
  await call(updateNavigationTranslation, as(), { language: "de", keepUpToDate: false, texts: { Blog: "Blog", Status: "" } });
  expect(await stored()).toEqual({ de: { auto: false, texts: { Pricing: "Preise", Blog: "Blog" } } });
  await call(updateNavigationTranslation, as(), { language: "de", keepUpToDate: false });
  expect(await stored()).toEqual({ de: { auto: false, texts: { Pricing: "Preise", Blog: "Blog" } } });
});

test("Keep up to date turned off with one label edited: the AI's other labels stay, now the team's", async () => {
  await german();
  model.reply(labelsReply({ "0.n": "Preise", "1.n": "Status" }));
  await call(updateBranding, as(), { headerLinks: [link("Pricing"), link("Status")] });
  await languageTranslationsDone();
  await call(updateNavigationTranslation, as(), { language: "de", keepUpToDate: false, texts: { Pricing: "Tarife" } });
  expect(await stored()).toEqual({ de: { auto: false, texts: { Pricing: "Tarife", Status: "Status" } } });
});

test("readers at a language's address get the links' labels in it where they're translated, marked with its lang (the frame, from the client's header); else as written", async () => {
  await call(updateLanguages, as(), { languages: [{ code: "de", live: true, newPages: "manual" }] });
  onPortalHost(project.slug);
  await prisma.project.update({
    where: { id: project.id },
    data: { headerLinks: [link("Pricing"), link("constructor")], footerLinks: [link("Status")], sidebarLinks: [link("Pricing")], navigationTranslations: { de: { auto: false, texts: { Pricing: "Preise" } } } },
  });
  const frame = async (language?: string) => {
    const headers = new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin", ...(language && { [PAGE_LANGUAGE_HEADER]: language }) });
    const { brand } = await createCaller(await requestContext(headers)).portal.frame({});
    const { headerLinks, footerLinks, sidebarLinks } = brand as unknown as Record<string, { label: string; lang?: string }[]>;
    return [headerLinks, footerLinks, sidebarLinks].map((links) => links!.map(({ label, lang }) => ({ label, lang })));
  };
  // ("constructor", not translated there, as written: never the object's own property.)
  expect(await frame("de")).toEqual([
    [
      { label: "Preise", lang: "de" },
      { label: "constructor", lang: undefined },
    ],
    [{ label: "Status", lang: undefined }],
    [{ label: "Preise", lang: "de" }],
  ]);
  expect(await frame()).toEqual([
    [
      { label: "Pricing", lang: undefined },
      { label: "constructor", lang: undefined },
    ],
    [{ label: "Status", lang: undefined }],
    [{ label: "Pricing", lang: undefined }],
  ]);
});
