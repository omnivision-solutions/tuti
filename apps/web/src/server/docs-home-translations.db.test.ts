import { prisma } from "@tuti/db";
import { handlers, labelSource, languageTranslationsDone, queueStaleLabels } from "@tuti/jobs";
import { type ModelFake, startModelFake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { generateMetadata as docsMetadata } from "@/app/portal/[project]/(site)/docs/page";
import { PAGE_LANGUAGE_HEADER } from "@/lib/language-addresses";
import { requestContext } from "@/server/trpc/context";
import { createCaller } from "@/server/trpc/server";
import { call } from "@/test/call";
import { createProject, onPortalHost, signUp, type TestUser } from "@/test/helpers";
import { request } from "@/test/next-headers";

import { updateBranding } from "./operations/branding";
import { updateGlossary } from "./operations/glossary";
import { getDocsHomeTranslations, updateDocsHomeTranslation } from "./operations/label-translations";
import { retranslateLanguage, updateLanguages } from "./operations/languages";

/** The docs home's translations (docs/plan.md, Languages, L15): its title and subtitle in the project's languages. */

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
  // Its first board out of the way, so the docs home is the only label translated.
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
const german = (live = false) => call(updateLanguages, as(), { languages: [{ code: "de", live }] });
const stored = async () => (await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { docsHomeTranslations: true } })).docsHomeTranslations;
const translations = async () => (await call(getDocsHomeTranslations, as(), {})).translations;

test("the team's title and subtitle are translated into a language kept up to date, again when they change; a subtitle alone leaves the title empty", async () => {
  await german();
  model.reply(labelsReply({ "0.n": "Hilfe", "0.d": "Anleitungen und Antworten." }));
  await call(updateBranding, as(), { docsHome: { title: "Help", subtitle: "Guides and answers." } });
  await languageTranslationsDone();
  expect(await translations()).toEqual([{ language: "de", title: "Hilfe", subtitle: "Anleitungen und Antworten.", keepUpToDate: true }]);
  model.reply(labelsReply({ "0.d": "Alles über Acme." }));
  await call(updateBranding, as(), { docsHome: { title: "", subtitle: "All about Acme." } });
  await languageTranslationsDone();
  expect(await translations()).toEqual([{ language: "de", title: "", subtitle: "Alles über Acme.", keepUpToDate: true }]);
});

test("a docs home without words of the team's isn't translated (readers see the portal's own), nor claimed by the retry job", async () => {
  await german();
  await call(updateBranding, as(), { docsHome: { popular: false } });
  await languageTranslationsDone();
  // Nothing asked of the model (model.done would fail on an unscripted request).
  expect(await stored()).toEqual({});
  expect(await queueStaleLabels()).toBe(0);
  expect(await translations()).toEqual([{ language: "de", title: null, subtitle: null, keepUpToDate: false }]);
});

test("one written another way is found by the retry job; Retranslate and a glossary change make it again; a removed language's goes", async () => {
  await german();
  await prisma.project.update({ where: { id: project.id }, data: { docsTitle: "Board help" } });
  model.reply(labelsReply({ "0.n": "Board-Hilfe" }));
  await handlers.retryArticleTranslations({}, log);
  await languageTranslationsDone();
  expect(await translations()).toMatchObject([{ title: "Board-Hilfe", subtitle: "" }]);
  model.reply(labelsReply({ "0.n": "Board-Hilfe!" }));
  await call(retranslateLanguage, as(), { code: "de" });
  await languageTranslationsDone();
  expect(await translations()).toMatchObject([{ title: "Board-Hilfe!" }]);
  model.reply(labelsReply({ "0.n": "Tafel-Hilfe" }));
  await call(updateGlossary, as(), { terms: [{ term: "Board", translations: { de: "Tafel" } }] });
  await languageTranslationsDone();
  expect(await translations()).toMatchObject([{ title: "Tafel-Hilfe" }]);
  await call(updateLanguages, as(), { languages: [] });
  expect(await stored()).toEqual({});
});

test("the team's own title and subtitle in a language: never replaced; kept up to date again, it's translated anew", async () => {
  await call(updateLanguages, as(), { languages: [{ code: "de", newPages: "manual" }] });
  await prisma.project.update({ where: { id: project.id }, data: { docsTitle: "Help", docsSubtitle: "Guides." } });
  expect(await call(updateDocsHomeTranslation, as(), { language: "de", keepUpToDate: false, title: "Hilfe", subtitle: "" })).toEqual({ language: "de", title: "Hilfe", subtitle: "", keepUpToDate: false });
  // The team's own stays as the text changes: never made again.
  await call(updateBranding, as(), { docsHome: { title: "Help center" } });
  await languageTranslationsDone();
  expect(await translations()).toEqual([{ language: "de", title: "Hilfe", subtitle: "", keepUpToDate: false }]);
  await expect(call(updateDocsHomeTranslation, as(), { language: "de", keepUpToDate: false, title: "", subtitle: "" })).rejects.toMatchObject({ status: 400 });
  await expect(call(updateDocsHomeTranslation, as(), { language: "fr", keepUpToDate: false, title: "Aide" })).rejects.toMatchObject({ status: 400 });
  model.reply(labelsReply({ "0.n": "Hilfecenter", "0.d": "Anleitungen." }));
  expect(await call(updateDocsHomeTranslation, as(), { language: "de", keepUpToDate: true })).toEqual({ language: "de", title: null, subtitle: null, keepUpToDate: true });
  await languageTranslationsDone();
  expect(await translations()).toEqual([{ language: "de", title: "Hilfecenter", subtitle: "Anleitungen.", keepUpToDate: true }]);
});

test("readers at a language's address get the docs home in it where it's translated and current (the frame, from the client's header, and the page's description); else the team's", async () => {
  await german(true);
  onPortalHost(project.slug);
  await prisma.project.update({
    where: { id: project.id },
    data: { docsTitle: "Help", docsSubtitle: "Guides.", docsHomeTranslations: { de: { name: "Hilfe", description: "Anleitungen.", auto: false, source: labelSource("Help", "Guides.") } } },
  });
  const frame = async (language?: string) => {
    const headers = new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin", ...(language && { [PAGE_LANGUAGE_HEADER]: language }) });
    const { brand } = await createCaller(await requestContext(headers)).portal.frame({});
    const { title, subtitle, lang } = (brand as { docsHome: { title: string; subtitle: string; lang?: string } }).docsHome;
    return { title, subtitle, lang };
  };
  expect(await frame("de")).toEqual({ title: "Hilfe", subtitle: "Anleitungen.", lang: "de" });
  expect(await frame()).toEqual({ title: "Help", subtitle: "Guides.", lang: undefined });
  const params = { params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({}) } as never;
  request.headers = { "x-tuti-language": "de", "x-tuti-language-prefix": "/de", "x-tuti-language-default": "en" };
  expect(await docsMetadata(params)).toMatchObject({ description: "Anleitungen." });
  // One kept up to date made from an older subtitle: the team's.
  await prisma.project.update({ where: { id: project.id }, data: { docsHomeTranslations: { de: { name: "Hilfe", description: "Anleitungen.", auto: true, source: labelSource("Help", "Old.") } } } });
  expect(await frame("de")).toEqual({ title: "Help", subtitle: "Guides.", lang: undefined });
  expect(await docsMetadata(params)).toMatchObject({ description: "Guides." });
  // The team's own there, then the team's title and subtitle cleared: the portal's own words, as at the default address.
  await prisma.project.update({ where: { id: project.id }, data: { docsTitle: "", docsSubtitle: "", docsHomeTranslations: { de: { name: "Hilfe", description: "", auto: false, source: labelSource("Help", "Guides.") } } } });
  expect(await frame("de")).toEqual({ title: "", subtitle: "", lang: undefined });
});
