import { prisma } from "@tuti/db";
import { handlers, languageTranslationsDone, queueStaleLabels } from "@tuti/jobs";
import { type ModelFake, startModelFake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { PAGE_LANGUAGE_HEADER } from "@/lib/language-addresses";
import { requestContext } from "@/server/trpc/context";
import { createCaller } from "@/server/trpc/server";
import { call } from "@/test/call";
import { createProject, onPortalHost, signUp, type TestUser } from "@/test/helpers";

import { updateGlossary } from "./operations/glossary";
import { getWidgetTranslations, updateWidgetTranslation } from "./operations/label-translations";
import { retranslateLanguage, updateLanguages } from "./operations/languages";
import { updateWidgetSettings } from "./operations/widget";

/** The widget's translations (docs/plan.md, Languages, L15): its panel's heading, greeting and quick links' labels. */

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
  // Its first board out of the way, so the widget's words are the only labels translated.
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
const german = () => call(updateLanguages, as(), { languages: [{ code: "de" }] });
const stored = async () => (await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { widgetTranslations: true } })).widgetTranslations;

test("Home's heading, greeting and quick links are translated into a language kept up to date; the launcher's default label and empty ones aren't; a new one is", async () => {
  await german();
  model.reply(labelsReply({ "0.n": "Hallo!", "1.n": "Status" }));
  await call(updateWidgetSettings, as(), { label: "Feedback", greeting: "Hi!", links: [link("Status")] });
  await languageTranslationsDone();
  expect((await call(getWidgetTranslations, as(), {})).translations).toEqual([
    {
      language: "de",
      texts: [
        { text: "Hi!", translation: "Hallo!" },
        { text: "Status", translation: "Status" },
      ],
      keepUpToDate: true,
    },
  ]);
  model.reply(labelsReply({ "0.n": "Wie können wir helfen?" }));
  await call(updateWidgetSettings, as(), { title: "How can we help?" });
  await languageTranslationsDone();
  expect(await stored()).toEqual({ de: { auto: true, texts: { "Hi!": "Hallo!", Status: "Status", "How can we help?": "Wie können wir helfen?" } } });
});

test("the launcher's label, once the team names it, is translated with the widget's words", async () => {
  await german();
  model.reply(labelsReply({ "0.n": "Hilfe & Ideen" }));
  await call(updateWidgetSettings, as(), { label: "Help & ideas" });
  await languageTranslationsDone();
  expect(await stored()).toEqual({ de: { auto: true, texts: { "Help & ideas": "Hilfe & Ideen" } } });
});

test("a launcher label the team named before (no save since) is found and translated by the retry job", async () => {
  await german();
  await prisma.project.update({ where: { id: project.id }, data: { widgetLabel: "Help & ideas" } });
  expect(await queueStaleLabels()).toBe(1);
  model.reply(labelsReply({ "0.n": "Hilfe & Ideen" }));
  await handlers.retryArticleTranslations({}, log);
  await languageTranslationsDone();
  expect(await stored()).toEqual({ de: { auto: true, texts: { "Help & ideas": "Hilfe & Ideen" } } });
});

test("a save changing only the greeting, or only the quick links, has them translated too", async () => {
  await german();
  model.reply(labelsReply({ "0.n": "Hallo!" }));
  await call(updateWidgetSettings, as(), { greeting: "Hi!" });
  await languageTranslationsDone();
  expect(await stored()).toEqual({ de: { auto: true, texts: { "Hi!": "Hallo!" } } });
  model.reply(labelsReply({ "0.n": "Statusseite" }));
  await call(updateWidgetSettings, as(), { links: [link("Status")] });
  await languageTranslationsDone();
  expect(await stored()).toEqual({ de: { auto: true, texts: { "Hi!": "Hallo!", Status: "Statusseite" } } });
});

test("words written another way are found by the retry job; Retranslate and a glossary change make them again; the team's own stay; a removed language's go", async () => {
  await german();
  // The launcher's default label isn't one to translate: nothing to claim.
  expect(await queueStaleLabels()).toBe(0);
  await prisma.project.update({ where: { id: project.id }, data: { widgetTitle: "Board help" } });
  expect(await queueStaleLabels()).toBe(1);
  model.reply(labelsReply({ "0.n": "Board-Hilfe" }));
  await handlers.retryArticleTranslations({}, log);
  await languageTranslationsDone();
  expect(await stored()).toEqual({ de: { auto: true, texts: { "Board help": "Board-Hilfe" } } });
  model.reply(labelsReply({ "0.n": "Hilfe zum Board" }));
  await call(retranslateLanguage, as(), { code: "de" });
  await languageTranslationsDone();
  model.reply(labelsReply({ "0.n": "Tafel-Hilfe" }));
  await call(updateGlossary, as(), { terms: [{ term: "Board", translations: { de: "Tafel" } }] });
  await languageTranslationsDone();
  expect(await stored()).toEqual({ de: { auto: true, texts: { "Board help": "Tafel-Hilfe" } } });
  expect(await call(updateWidgetTranslation, as(), { language: "de", keepUpToDate: false, texts: { "Board help": "Hilfe", Nowhere: "Nirgends" } })).toEqual({
    language: "de",
    texts: [{ text: "Board help", translation: "Hilfe" }],
    keepUpToDate: false,
  });
  await call(retranslateLanguage, as(), { code: "de" });
  await languageTranslationsDone();
  expect(await stored()).toEqual({ de: { auto: false, texts: { "Board help": "Hilfe" } } });
  await call(updateLanguages, as(), { languages: [] });
  expect(await stored()).toEqual({});
});

test("the team's own words saved in part: those left out stay, an empty one is taken out", async () => {
  await call(updateLanguages, as(), { languages: [{ code: "de", newPages: "manual" }] });
  await call(updateWidgetSettings, as(), { title: "Help", greeting: "Hi!", links: [link("Status")] });
  await call(updateWidgetTranslation, as(), { language: "de", keepUpToDate: false, texts: { Help: "Hilfe", "Hi!": "Hallo!" } });
  await call(updateWidgetTranslation, as(), { language: "de", keepUpToDate: false, texts: { Status: "Statusseite", "Hi!": "" } });
  expect(await stored()).toEqual({ de: { auto: false, texts: { Help: "Hilfe", Status: "Statusseite" } } });
});

test("the panel at a language's address has the team's words in it where they're translated, marked with its lang; else as written", async () => {
  await call(updateLanguages, as(), { languages: [{ code: "de", live: true, newPages: "manual" }] });
  onPortalHost(project.slug);
  await prisma.project.update({
    where: { id: project.id },
    data: { widgetTitle: "Help", widgetGreeting: "Hi!", widgetLinks: [link("Status"), link("Blog")], widgetTranslations: { de: { auto: false, texts: { Help: "Hilfe", Status: "Statusseite" } } } },
  });
  const panel = async (language?: string) => {
    const headers = new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin", ...(language && { [PAGE_LANGUAGE_HEADER]: language }) });
    const { settings } = await createCaller(await requestContext(headers)).widget.frame({ project: project.slug });
    const { title, titleLang, greeting, greetingLang, links } = settings as { title: string; titleLang?: string; greeting: string; greetingLang?: string; links: { label: string; lang?: string }[] };
    return { title, titleLang, greeting, greetingLang, links: links.map(({ label, lang }) => ({ label, lang })) };
  };
  expect(await panel("de")).toEqual({
    title: "Hilfe",
    titleLang: "de",
    greeting: "Hi!",
    greetingLang: undefined,
    links: [
      { label: "Statusseite", lang: "de" },
      { label: "Blog", lang: undefined },
    ],
  });
  expect(await panel()).toEqual({ title: "Help", titleLang: undefined, greeting: "Hi!", greetingLang: undefined, links: [{ label: "Status", lang: undefined }, { label: "Blog", lang: undefined }] });
});
