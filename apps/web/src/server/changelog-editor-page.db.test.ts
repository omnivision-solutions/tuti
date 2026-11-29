import { prisma } from "@tuti/db";
import type { ReactElement, ReactNode } from "react";
import { beforeEach, expect, test } from "vitest";

import ChangelogEntryEditorPage from "@/app/app/(workspace)/[project]/changelog/[number]/page";
import { ChangelogForm } from "@/components/changelog";
import { ChangelogEntryVersionEditor } from "@/components/changelog-languages";
import { LeftoverScreenshots } from "@/components/screenshot-lines";
import { actAs, createProject, signUp, type TestUser } from "@/test/helpers";

import { createChangelogEntry, publishChangelogEntry } from "./operations/changelog";
import { updateLanguages } from "./operations/languages";
import { call } from "./operations/run";

/** The team's changelog entry editor page (changelog.editor through the caller): what it renders, as returned. */

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
let number: number;
let entryId: string;
const as = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });

/** "Dark mode", published, with German to open from its language pill. */
beforeEach(async () => {
  owner = await signUp("Owner");
  project = await createProject(owner);
  await call(updateLanguages, as(), { languages: [{ code: "de", newPages: "manual" }] });
  ({ number } = await call(createChangelogEntry, as(), { title: "Dark mode", body: "Switch themes from your profile menu." }));
  await call(publishChangelogEntry, as(), { number });
  ({ id: entryId } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number } }));
  actAs(owner);
});

/** Every element of the page at `?language=` (as returned, its components not rendered), with its props. */
async function page(language?: string) {
  const all: { type: unknown; props: Record<string, unknown> }[] = [];
  const walk = (node: ReactNode) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node && typeof node === "object" && "props" in node) {
      const { props } = node as ReactElement<Record<string, unknown>>;
      all.push({ type: (node as ReactElement).type, props });
      walk(props.children as ReactNode);
    }
  };
  const searchParams = Promise.resolve(language === undefined ? {} : { language });
  walk((await ChangelogEntryEditorPage({ params: Promise.resolve({ project: project.slug, number: String(number) }), searchParams } as never)) as ReactNode);
  return all;
}
const has = (elements: Awaited<ReturnType<typeof page>>, type: unknown) => elements.filter((element) => element.type === type);

test("a language version open, a run's leftover screenshots are still placed: the page has them asked about once", async () => {
  // Ended without its screenshots in the text (an older worker's): the read says leftover, writing nothing.
  await prisma.screenshotRun.create({ data: { projectId: project.id, changelogEntryId: entryId, state: "DONE", placedAt: null } });
  const elements = await page("de");
  expect(has(elements, ChangelogEntryVersionEditor)).toHaveLength(1);
  expect(has(elements, LeftoverScreenshots).map(({ props }) => props.poll)).toEqual([`/app/${project.slug}/changelog/${number}/screenshots`]);
  // Nothing left over: nothing asked.
  await prisma.screenshotRun.updateMany({ where: { changelogEntryId: entryId }, data: { placedAt: new Date() } });
  expect(has(await page("de"), LeftoverScreenshots)).toEqual([]);
});

test("a ?language= the read wouldn't take (21 characters and more) opens the default language, as an unknown one does, not an error page", async () => {
  for (const language of ["d".repeat(21), "no-such-language"]) {
    const elements = await page(language);
    expect(has(elements, ChangelogForm)).toHaveLength(1);
    expect(has(elements, ChangelogEntryVersionEditor)).toEqual([]);
  }
});
