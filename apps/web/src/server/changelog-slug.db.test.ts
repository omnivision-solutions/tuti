import { prisma } from "@tuti/db";
import { claimChangelogSlug, fillChangelogSlugs, lockProject } from "@tuti/jobs";
import type { ReactNode } from "react";
import { beforeEach, expect, test } from "vitest";

import ChangelogEntryPage from "@/app/portal/[project]/(site)/changelog/[number]/page";
import { GET as rss } from "@/app/portal/[project]/(site)/changelog/rss.xml/route";
import { GET as llms } from "@/app/portal/[project]/(site)/llms.txt/route";
import { GET as sitemap } from "@/app/portal/[project]/(site)/sitemap.xml/route";
import { call } from "@/test/call";
import { actAs, createProject, onPortalHost, signUp, type TestUser } from "@/test/helpers";
import { request } from "@/test/next-headers";

import { entryFile } from "./portal-files/entry-md";
import { requestContext } from "./trpc/context";
import { createCaller } from "./trpc/server";
import { createChangelogEntry, deleteChangelogEntry, getChangelogEntry, publishChangelogEntry, unpublishChangelogEntry, updateChangelogEntry } from "./operations/changelog";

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
/** Someone signed in on the portal who isn't on the team, calling through /api/trpc. */
async function readerCaller() {
  actAs(await signUp("Reader"));
  return createCaller(await requestContext(new Headers({ host: request.host, cookie: request.cookie })));
}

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
  // Unpublished, the team still gets it by its slug; to a reader it isn't there.
  expect(await call(getChangelogEntry, as(), { slug: "night-mode" })).toMatchObject({ number, status: "draft" });
  await expect((await readerCaller()).changelog.get({ project: project.slug, slug: "night-mode" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  actAs(owner);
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

test("a deleted entry's slug is never another's: the next entry with its title gets the next one", async () => {
  const number = await write("Dark mode");
  expect((await publish(number)).slug).toBe("dark-mode");
  await call(deleteChangelogEntry, as(), { number });
  expect((await publish(await write("Dark mode"))).slug).toBe("dark-mode-2");
  // Another project's are its own.
  const other = await createProject(owner);
  const elsewhere = (await call(createChangelogEntry, { ...as(), projectId: other.id }, { title: "Dark mode", body: "What changed." })).number;
  expect((await call(publishChangelogEntry, { ...as(), projectId: other.id }, { number: elsewhere })).slug).toBe("dark-mode");
});

test("a delete racing a publish waits for it, then retires the slug the publish gave", async () => {
  const number = await write("Dark mode");
  const { id } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number } });
  let deleted: Promise<unknown> = Promise.resolve();
  // A publish, as publishChangelogEntry takes it: the project's lock, then the entry published with its slug.
  await prisma.$transaction(
    async (tx) => {
      await lockProject(tx, project.id);
      await tx.changelogEntry.update({ where: { id }, data: { publishedAt: new Date() } });
      expect(await claimChangelogSlug(tx, id)).toBe("dark-mode");
      // Started before this publish commits (a draft without a slug then).
      let settled = false;
      deleted = call(deleteChangelogEntry, as(), { number })
        .catch((error: unknown) => error)
        .finally(() => (settled = true));
      // Until it's done, or waits for a lock (this publish's): then the publish commits.
      await expect
        .poll(
          async () =>
            settled ||
            (await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)[0]!.n > 0,
          { timeout: 5000 },
        )
        .toBe(true);
    },
    { timeout: 10_000 },
  );
  expect(await deleted).toEqual({ deleted: number });
  expect(await prisma.changelogRetiredSlug.findMany({ where: { projectId: project.id }, select: { slug: true } })).toEqual([{ slug: "dark-mode" }]);
  expect((await publish(await write("Dark mode"))).slug).toBe("dark-mode-2");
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

test("what readers get of the changelog names entries by their slugs, never their numbers, ids or when they were written", async () => {
  const { id } = await publish(await write("Dark mode")).then(({ number }) => prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number } }));
  const reader = await readerCaller();
  const reads = await Promise.all([
    reader.changelog.portalList({ project: project.slug, page: 1 }),
    reader.changelog.portalMenu({ project: project.slug }),
    reader.changelog.portalEntry({ project: project.slug, slug: "dark-mode" }),
    reader.widget.whatsNew({ project: project.slug }),
    reader.changelog.list({ project: project.slug }),
    // The API's own read, by its slug (its number names it to the team only).
    reader.changelog.get({ project: project.slug, slug: "dark-mode" }),
  ]);
  for (const read of reads) {
    const json = JSON.stringify(read);
    expect(json).toContain('"slug":"dark-mode"');
    // A cuid starts with when it was made.
    for (const told of ['"number"', '"createdAt"', id]) {
      expect(json).not.toContain(told);
    }
  }
});

test("readers' lists order entries by when they were published, ties by slug, never by the order they were written", async () => {
  // Written Alpha, Zulu, Mike; Alpha and Zulu published at the same moment, Mike (written last) a day before.
  const at = new Date("2026-06-02T10:00:00.000Z");
  for (const [title, publishedAt] of [["Alpha", at], ["Zulu", at], ["Mike", new Date("2026-06-01T10:00:00.000Z")]] as const) {
    const { number } = await publish(await write(title));
    await prisma.changelogEntry.update({ where: { projectId_number: { projectId: project.id, number } }, data: { publishedAt } });
  }
  const order = ["alpha", "zulu", "mike"];
  const linked = (text: string) => [...text.matchAll(/\/changelog\/(alpha|zulu|mike)\b/g)].map((m) => m[1]).filter((slug, i, all) => all.indexOf(slug) === i);
  const params = { params: Promise.resolve({ project: project.slug }) } as never;
  expect(linked(await (await sitemap(new Request("http://x/"), params)).text())).toEqual(order);
  expect(linked(await (await llms(new Request("http://x/"), params)).text())).toEqual(order);
  expect(linked(await (await rss(new Request("http://x/"), params)).text())).toEqual(order);
  const reader = await readerCaller();
  expect((await reader.changelog.portalMenu({ project: project.slug })).entries.map((entry) => entry.slug)).toEqual(order);
  expect((await reader.changelog.portalList({ project: project.slug, page: 1 })).entries.map((entry) => entry.slug)).toEqual(order);
  expect((await reader.changelog.list({ project: project.slug })).entries.map((entry) => entry.slug)).toEqual(order);
  expect((await reader.widget.whatsNew({ project: project.slug })).entries.map((entry) => entry.slug)).toEqual(order);
});
