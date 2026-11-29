import { prisma } from "@tuti/db";
import { expect, test } from "vitest";

import { actAs, callerNow, createProject, signUp } from "@/test/helpers";
import { said } from "@/test/team";

import { languageLine } from "@/lib/language-line";

/** Settings → Languages' saves through tRPC, as the person acting (actAs): `{}`, or `{ error }` with why not. */
const done = async (answer: Promise<unknown>) => {
  const { error } = await said(answer);
  return error === undefined ? {} : { error };
};
type Code = Parameters<Awaited<ReturnType<typeof callerNow>>["languages"]["add"]>[0]["code"];
const addLanguage = async (project: string, code: string) => done((await callerNow()).languages.add({ project, code: code as Code }));
const removeLanguage = async (project: string, code: string) => done((await callerNow()).languages.remove({ project, code: code as Code }));
const updateLanguage = async (project: string, code: string, changes: { newPages?: "automatic" | "manual"; instructions?: string; productAvailable?: boolean; live?: boolean }) =>
  done((await callerNow()).languages.change({ project, code: code as Code, ...changes }));

async function setUp() {
  const owner = await signUp();
  const project = await createProject(owner);
  actAs(owner);
  const settings = async () => (await callerNow()).settings.languages({ project: project.slug });
  return { slug: project.slug, projectId: project.id, settings, languages: async () => (await settings()).languages.languages };
}

test("Settings → Languages: adding, changing one and removing one leave the others as they were", async () => {
  const { slug, languages } = await setUp();
  expect(await addLanguage(slug, "de")).toEqual({});
  expect(await updateLanguage(slug, "de", { instructions: "Use du.", productAvailable: true })).toEqual({});
  expect(await addLanguage(slug, "fr")).toEqual({});
  expect(await updateLanguage(slug, "fr", { live: true, newPages: "manual" })).toEqual({});
  expect(await languages()).toEqual([
    { code: "de", name: "German", newPages: "automatic", instructions: "Use du.", productAvailable: true, live: false, articles: { translated: 0, waiting: 0, why: null }, entries: { translated: 0, waiting: 0, why: null } },
    { code: "fr", name: "French", newPages: "manual", instructions: "", productAvailable: false, live: true, articles: { translated: 0, waiting: 0, why: null }, entries: { translated: 0, waiting: 0, why: null } },
  ]);

  expect(await removeLanguage(slug, "de")).toEqual({});
  expect(await languages()).toEqual([{ code: "fr", name: "French", newPages: "manual", instructions: "", productAvailable: false, live: true, articles: { translated: 0, waiting: 0, why: null }, entries: { translated: 0, waiting: 0, why: null } }]);
  expect(await updateLanguage(slug, "de", { live: true })).toEqual({ error: "That language was removed" });
  expect(await addLanguage(slug, "fr")).toEqual({ error: "Each language once" });
});

test("two languages added at once are both kept: each add reads and saves the list under the project's lock", async () => {
  const { slug, languages } = await setUp();
  expect(await Promise.all([addLanguage(slug, "de"), addLanguage(slug, "fr"), addLanguage(slug, "es")])).toEqual([{}, {}, {}]);
  expect((await languages()).map(({ code }) => code).sort()).toEqual(["de", "es", "fr"]);
  // A change and a removal at once: neither undoes the other.
  expect(await Promise.all([updateLanguage(slug, "de", { instructions: "Use du." }), removeLanguage(slug, "fr")])).toEqual([{}, {}]);
  expect((await languages()).map(({ code, instructions }) => [code, instructions]).sort()).toEqual([["de", "Use du."], ["es", ""]]);
});

test("a language's translated count and the pages it's of are the published articles and changelog entries only: never sample ones, drafts or deleted articles", async () => {
  const { slug, projectId, settings } = await setUp();
  expect(await addLanguage(slug, "de")).toEqual({});
  expect(await updateLanguage(slug, "de", { newPages: "manual" })).toEqual({});
  const published = new Date();
  await prisma.article.createMany({
    data: [
      { projectId, slug: "billing", title: "Billing", publishedAt: published },
      { projectId, slug: "sample", title: "Sample", publishedAt: published, sample: true },
      { projectId, slug: "draft", title: "Draft" },
      // Deleted (unpublished with it: the database refuses a deleted article that is still published).
      { projectId, slug: "gone", title: "Gone", deletedAt: published },
    ],
  });
  await prisma.changelogEntry.createMany({
    data: [
      { projectId, number: 1, title: "Dark mode", publishedAt: published },
      { projectId, number: 2, title: "Sample entry", publishedAt: published, sample: true },
      { projectId, number: 3, title: "Draft entry" },
    ],
  });
  // The sample's and the draft's German versions don't make the row say all.
  const articleId = async (slug: string) => (await prisma.article.findFirstOrThrow({ where: { projectId, slug } })).id;
  for (const article of ["sample", "draft"]) {
    await prisma.articleTranslation.create({ data: { articleId: await articleId(article), projectId, language: "de", automatic: false, title: "Beispiel", publishedAt: published } });
  }
  const { languages, pages } = await settings();
  // The published article and the published entry.
  expect(pages).toBe(2);
  expect(languageLine(languages.languages[0]!, pages)).toBe("Manual · 0 of 2 translated");
});
