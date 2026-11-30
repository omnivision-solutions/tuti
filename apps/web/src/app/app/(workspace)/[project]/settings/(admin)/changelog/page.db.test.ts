import { isValidElement, type ReactElement } from "react";
import { prisma } from "@tuti/db";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ChangelogStyleForm } from "@/components/changelog";
import { settingsGroups } from "@/lib/settings-pages";
import { actAs, callerAs, createProject, signUp, type TestUser } from "@/test/helpers";

import ChangelogSettingsPage from "./page";

/** Settings → Changelog: its covers are there with AI or without; how AI drafts, only with it. */

let slug: string;
let owner: TestUser;
afterEach(() => {
  vi.unstubAllEnvs();
});
beforeEach(async () => {
  owner = await signUp("Owner");
  slug = (await createProject(owner)).slug;
  actAs(owner);
});

/** The page's form, as the page sends it. */
async function form() {
  const pane = (await ChangelogSettingsPage({ params: Promise.resolve({ project: slug }) } as never)) as ReactElement<{ children: ReactElement[] }>;
  const found = [pane.props.children].flat().find((child) => isValidElement(child) && child.type === ChangelogStyleForm);
  return found as ReactElement<{ model: unknown }>;
}

test("without AI, the page is there with the cover only, and its link with the portal's pages", async () => {
  vi.stubEnv("OPENAI_API_KEY", "");
  expect((await form()).props.model).toBeNull();
  expect(settingsGroups(slug, true).find((group) => group.title === "Portal")!.pages.map((page) => page.title)).toContain("Changelog");
});

test("the examples picked are in the changelog's order, newest first, whatever order they were picked in", async () => {
  const { id: projectId } = await prisma.project.findUniqueOrThrow({ where: { slug }, select: { id: true } });
  const day = 24 * 60 * 60 * 1000;
  for (const [number, ago] of [
    [1, 3],
    [2, 2],
    [3, 1],
  ] as const) {
    await prisma.changelogEntry.create({ data: { projectId, number, title: `Release ${number}`, body: "", publishedAt: new Date(Date.now() - ago * day) } });
  }
  const caller = await callerAs(owner);
  await caller.changelogStyle.update({ project: slug, examples: [1, 3] });
  expect((await caller.changelogStyle.settings({ project: slug })).examples).toEqual([3, 1]);
});

test("Your background saved with no background (removed through the API) opens as the automatic pick, as it draws", async () => {
  await prisma.project.update({ where: { slug }, data: { changelogCoverDesign: "background", changelogCoverBackgroundId: null } });
  expect((await (await callerAs(owner)).changelogStyle.settings({ project: slug })).coverDesign).toBeNull();
});
