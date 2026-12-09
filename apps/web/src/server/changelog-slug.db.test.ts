import { prisma } from "@tuti/db";
import { fillChangelogSlugs } from "@tuti/jobs";
import type { ReactNode } from "react";
import { beforeEach, expect, test } from "vitest";

import ChangelogEntryPage from "@/app/portal/[project]/(site)/changelog/[number]/page";
import { call } from "@/test/call";
import { createProject, onPortalHost, signUp, type TestUser } from "@/test/helpers";
import { request } from "@/test/next-headers";

import { entryFile } from "./portal-files/entry-md";
import { requestContext } from "./trpc/context";
import { createCaller } from "./trpc/server";
import { createChangelogEntry, publishChangelogEntry, unpublishChangelogEntry, updateChangelogEntry } from "./operations/changelog";

/** A changelog entry's portal address, /changelog/<slug>: its number's order stays out of it. */

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
const as = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });

beforeEach(async () => {
  owner = await signUp("Owner");
  project = await createProject(owner);
  onPortalHost(project.slug);
});

const write = async (title: string) => (await call(createChangelogEntry, as(), { title, body: "What changed." })).number;
const publish = (number: number) => call(publishChangelogEntry, as(), { number });

/** The entry page at /changelog/<param>: "page", or where it redirects ("308 <path>"), or "404". */
const opened = (param: string) =>
  ChangelogEntryPage({ params: Promise.resolve({ project: project.slug, number: param }), searchParams: Promise.resolve({}) } as never).then(
    (node: ReactNode) => (node ? "page" : "none"),
    (error: { digest?: string }) => {
      const redirect = error.digest?.match(/^NEXT_REDIRECT;\w+;([^;]+);(\d+);/);
      return redirect ? `${redirect[2]} ${redirect[1]}` : error.digest === "NEXT_HTTP_ERROR_FALLBACK;404" ? "404" : Promise.reject(error);
    },
  );

test("an entry's slug follows its title while it's a draft, is set at its first publish, then stays when it's retitled or published again", async () => {
  const number = await write("Dark mode");
  await call(updateChangelogEntry, as(), { number, title: "Night mode" });
  expect((await call(updateChangelogEntry, as(), { number, body: "What changed." })).slug).toBeNull();
  const published = await publish(number);
  expect(published).toMatchObject({ slug: "night-mode", url: expect.stringMatching(/\/changelog\/night-mode$/) });
  await call(updateChangelogEntry, as(), { number, title: "Night mode, everywhere" });
  await call(unpublishChangelogEntry, as(), { number });
  await call(updateChangelogEntry, as(), { number, title: "Dark theme" });
  expect((await publish(number)).slug).toBe("night-mode");
});

test("a slug is unique in the project, never all digits and never one of the changelog's own pages", async () => {
  const slugs = [];
  for (const title of ["Night mode", "Night mode", "2026", "2027", "Subscription"]) {
    slugs.push((await publish(await write(title))).slug);
  }
  expect(slugs).toEqual(["night-mode", "night-mode-2", "update", "update-2", "subscription-2"]);
  // Another project's entries have their own.
  const other = await createProject(owner);
  const number = (await call(createChangelogEntry, { ...as(), projectId: other.id }, { title: "Night mode", body: "What changed." })).number;
  expect((await call(publishChangelogEntry, { ...as(), projectId: other.id }, { number })).slug).toBe("night-mode");
});

test("only an entry published before slugs keeps its number as an address (redirected for good, its Markdown too); any other entry's number is nothing", async () => {
  const number = await publish(await write("Dark mode")).then((entry) => entry.number);
  expect(await opened("dark-mode")).toBe("page");
  expect((await entryFile(project.slug, "dark-mode"))?.status).toBeUndefined();
  expect(await opened(String(number))).toBe("404");
  expect(await entryFile(project.slug, String(number))).toBeNull();
  expect(await opened("dark-mode-2")).toBe("404");

  // Published before entries had slugs: at its number until the server's start gives it one, then redirected there.
  const old = await write("Faster search");
  await prisma.changelogEntry.update({ where: { projectId_number: { projectId: project.id, number: old } }, data: { publishedAt: new Date() } });
  expect(await opened(String(old))).toBe("page");
  await fillChangelogSlugs({ info: () => {}, warn: () => {} });
  expect(await opened(String(old))).toBe("308 /changelog/faster-search");
  expect(await entryFile(project.slug, String(old))).toMatchObject({ status: 308, headers: { location: "/changelog/faster-search.md" } });
});

test("what readers get of the changelog names entries by their slugs, never their numbers", async () => {
  await publish(await write("Dark mode"));
  const reader = createCaller(await requestContext(new Headers({ host: request.host })));
  const reads = await Promise.all([
    reader.changelog.portalList({ project: project.slug, page: 1 }),
    reader.changelog.portalMenu({ project: project.slug }),
    reader.changelog.portalEntry({ project: project.slug, slug: "dark-mode" }),
    reader.widget.whatsNew({ project: project.slug }),
  ]);
  for (const read of reads) {
    expect(JSON.stringify(read)).toContain('"slug":"dark-mode"');
    expect(JSON.stringify(read)).not.toContain('"number"');
  }
});
