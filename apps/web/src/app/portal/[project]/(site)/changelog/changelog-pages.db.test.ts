import { billingFile } from "@tuti/testkit";
import { prisma } from "@tuti/db";
import { isValidElement, type ReactNode } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import { ChangelogEntryView, entryTitleId } from "@/components/changelog-entry";
import { changelogMetadata } from "@/components/changelog-pages";
import { ChangelogSeen } from "@/components/changelog-seen";
import { ChangelogSubscribe } from "@/components/changelog-subscribe";
import { OnThisPage } from "@/components/on-this-page";
import { COMMENTS_HEADING } from "@/lib/comment-threads";
import { requestContext } from "@/server/trpc/context";
import { createCaller } from "@/server/trpc/server";
import { actAs, asTheApp, createProject, onPortalHost, signUp } from "@/test/helpers";
import { request } from "@/test/next-headers";

import ChangelogPage from "./page";
import OlderChangelogPage from "./page/[page]/page";
import ChangelogEntryPage from "./[number]/page";

/** The changelog a page at a time: /changelog, then /changelog/page/2 and on. */

let project: Awaited<ReturnType<typeof createProject>>;

beforeEach(async () => {
  project = await createProject(await signUp());
  actAs(null);
  // 45 entries: two full pages of 20, and 5 on the third.
  await prisma.changelogEntry.createMany({
    data: Array.from({ length: 45 }, (_, i) => ({
      projectId: project.id,
      number: i + 1,
      title: `Entry ${i + 1}`,
      publishedAt: new Date(Date.UTC(2026, 0, 1, 0, i + 1)),
    })),
  });
});

/**
 * A page's entries (first and last number) and where its links go ("Newer entries", "Older entries", the tags' chips),
 * the month index's ("January 2026, 45 entries"), and `seen`, up to when it marks a signed-in reader's announcements seen;
 * or "308 <where>", "404". `tag`: `?tag=`.
 */
async function changelog(page?: string, tag?: string) {
  const params = Promise.resolve({ project: project.slug, ...(page !== undefined && { page }) });
  const searchParams = Promise.resolve(tag === undefined ? {} : { tag });
  const props = { params, searchParams } as never;
  const rendered = await (page === undefined ? ChangelogPage(props) : OlderChangelogPage(props)).then(
    (node) => node as ReactNode,
    (error: { digest?: string }) => {
      const redirect = error.digest?.match(/^NEXT_REDIRECT;\w+;([^;]+);(\d+);/);
      return redirect ? `${redirect[2]} ${redirect[1]}` : error.digest === "NEXT_HTTP_ERROR_FALLBACK;404" ? "404" : Promise.reject(error);
    },
  );
  if (typeof rendered === "string") {
    return rendered;
  }
  const entries: string[] = [];
  const links: Record<string, string> = {};
  const months: Record<string, string> = {};
  let seen: string | undefined;
  const walk = (node: ReactNode): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (isValidElement<{ children?: ReactNode; action?: ReactNode; entry?: { slug: string }; href?: string; "aria-label"?: string }>(node)) {
      if (node.props.entry) {
        // Entries made without a slug here: each at its number (changelogKey).
        entries.push(node.props.entry.slug);
      }
      if (node.type === ChangelogSeen) {
        seen = (node.props as { at: string }).at;
      }
      // A row of pills (the tags': FilterPills), its links given as items.
      for (const item of (node.props as { items?: { title: ReactNode; href: string }[] }).items ?? []) {
        if (typeof item.title === "string") {
          links[item.title] = item.href;
        }
      }
      // The month index (ChangelogMonths), its links given as months.
      for (const month of (node.props as { months?: { name: string; href: string }[] }).months ?? []) {
        months[month.name] = month.href;
      }
      if (node.props.href && node.type !== "a") {
        // A link between its pages (not the RSS feed's plain <a>): its words, beside any icon ("Older entries →").
        const children = [node.props.children].flat();
        if (children.some((child) => typeof child === "string")) {
          links[children.filter((child) => typeof child === "string").join("").trim()] = node.props.href;
        }
      }
      walk(node.props.children);
      // An empty state's button; the page header's tag pills.
      walk(node.props.action);
      walk((node.props as { pills?: ReactNode }).pills);
    }
  };
  walk(rendered);
  return { entries: entries.length ? `${entries[0]}–${entries.at(-1)}` : "none", ...links, ...(Object.keys(months).length > 0 && { months }), ...(seen && { seen }) };
}

test("older entries are at /changelog/page/<n>; the links between pages follow", async () => {
  expect(await changelog()).toEqual({
    entries: "45–26",
    "Older entries": "/changelog/page/2",
    months: { "January 2026, 45 entries": "/changelog#2026-01" },
  });
  expect(await changelog("2")).toEqual(
    expect.objectContaining({ entries: "25–6", "Newer entries": "/changelog", "Older entries": "/changelog/page/3" }),
  );
  expect(await changelog("3")).toEqual(expect.objectContaining({ entries: "5–1", "Newer entries": "/changelog/page/2" }));
});

test("page 1 is /changelog; past the last page, or not a page number, it's a 404", async () => {
  expect(await changelog("1")).toBe("308 /changelog");
  for (const page of ["4", "0", "02", "-1", "2.5", "two", "99999"]) {
    expect(await changelog(page)).toBe("404");
  }
});

test("a tag's chip lists only its entries, `?tag=` kept through the pages; the month index jumps to each month's page", async () => {
  // Newer than the 45 untagged January ones: 22 fixes in February, 3 in March, then something new in April.
  const at = (month: number, day: number) => new Date(Date.UTC(2026, month, day));
  await prisma.changelogEntry.createMany({
    data: [
      ...Array.from({ length: 25 }, (_, i) => ({ number: 46 + i, tags: ["FIXED" as const], publishedAt: i < 22 ? at(1, i + 1) : at(2, i - 21) })),
      { number: 71, tags: ["NEW" as const], publishedAt: at(3, 1) },
    ].map((entry) => ({ ...entry, projectId: project.id, title: `Entry ${entry.number}` })),
  });
  // An unpublished entry's tag gets no chip.
  await prisma.changelogEntry.create({ data: { projectId: project.id, number: 72, title: "Draft", tags: ["BREAKING"] } });

  const chips = { All: "/changelog", New: "/changelog?tag=new", Fixed: "/changelog?tag=fixed" };
  expect(await changelog()).toEqual({
    entries: "71–52",
    ...chips,
    "Older entries": "/changelog/page/2",
    months: {
      "April 2026, 1 entry": "/changelog#2026-04",
      "March 2026, 3 entries": "/changelog#2026-03",
      "February 2026, 22 entries": "/changelog#2026-02",
      "January 2026, 45 entries": "/changelog/page/2#2026-01",
    },
  });
  expect(await changelog(undefined, "fixed")).toEqual({
    entries: "70–51",
    ...chips,
    "Older entries": "/changelog/page/2?tag=fixed",
    months: { "March 2026, 3 entries": "/changelog?tag=fixed#2026-03", "February 2026, 22 entries": "/changelog?tag=fixed#2026-02" },
  });
  expect(await changelog("2", "fixed")).toEqual({
    entries: "50–46",
    ...chips,
    "Newer entries": "/changelog?tag=fixed",
    months: { "March 2026, 3 entries": "/changelog?tag=fixed#2026-03", "February 2026, 22 entries": "/changelog?tag=fixed#2026-02" },
  });
  expect(await changelog("1", "fixed")).toBe("308 /changelog?tag=fixed");
  expect(await changelog("3", "fixed")).toBe("404");
  // A tag no entry has: nothing, and a way back to all of them; a short list has no month index.
  expect(await changelog(undefined, "improved")).toEqual({ entries: "none", ...chips, "Show all entries": "/changelog" });
  expect(await changelog(undefined, "new")).toEqual({ entries: "71–71", ...chips });
  // Not a tag: every entry.
  expect(await changelog(undefined, "bogus")).toEqual(expect.objectContaining({ entries: "71–52", "Older entries": "/changelog/page/2" }));
});

test("signed in, the first page marks the latest announcement seen; a tag's page or an older one only when it shows that entry", async () => {
  const publishedAt = new Date();
  await prisma.changelogEntry.create({
    data: { projectId: project.id, number: 46, title: "Dark mode", tags: ["NEW"], announced: true, publishedAt },
  });
  // An older fix, so the Fixed tag has a page without the announcement.
  await prisma.changelogEntry.update({ where: { projectId_number: { projectId: project.id, number: 45 } }, data: { tags: ["FIXED"] } });
  actAs(await signUp());
  const seen = publishedAt.toISOString();
  expect(await changelog()).toEqual(expect.objectContaining({ entries: "46–27", seen }));
  expect(await changelog(undefined, "new")).toEqual(expect.objectContaining({ entries: "46–46", seen }));
  const fixes = await changelog(undefined, "fixed");
  expect(fixes).toEqual(expect.objectContaining({ entries: "45–45" }));
  expect(fixes).not.toHaveProperty("seen");
  const older = await changelog("2");
  expect(older).toEqual(expect.objectContaining({ entries: "26–7" }));
  expect(older).not.toHaveProperty("seen");
});

test("the first page marks the latest announcement seen even when quieter entries since push it to page 2", async () => {
  const announcedAt = new Date(Date.now() - 60 * 60 * 1000);
  await prisma.changelogEntry.create({
    data: { projectId: project.id, number: 46, title: "Dark mode", announced: true, publishedAt: announcedAt },
  });
  // 20 published since without announcing them: a page of them.
  await prisma.changelogEntry.createMany({
    data: Array.from({ length: 20 }, (_, i) => ({
      projectId: project.id,
      number: 47 + i,
      title: `Fix ${i + 1}`,
      publishedAt: new Date(announcedAt.getTime() + (i + 1) * 1000),
    })),
  });
  actAs(await signUp());
  expect(await changelog()).toEqual(expect.objectContaining({ entries: "66–47", seen: announcedAt.toISOString() }));
  expect(await changelog("2")).toEqual(expect.objectContaining({ entries: "46–27", seen: announcedAt.toISOString() }));
});

test("an announcement dated earlier than it went out is marked seen, as of when it went out, only on the page that shows it", async () => {
  const wentOut = new Date(Date.now() - 60 * 60 * 1000);
  // Dated before the 45 (on the last page), announced an hour ago.
  await prisma.changelogEntry.create({
    data: { projectId: project.id, number: 46, title: "Dark mode", announced: true, publishedAt: new Date(Date.UTC(2025, 11, 1)), announcedAt: wentOut },
  });
  actAs(await signUp());
  const latest = await changelog();
  expect(latest).toEqual(expect.objectContaining({ entries: "45–26" }));
  expect(latest).not.toHaveProperty("seen");
  expect(await changelog("3")).toEqual(expect.objectContaining({ entries: "5–46", seen: wentOut.toISOString() }));
});

test("two announcements published together: a tag's page showing only the earlier-numbered one doesn't mark the latest seen", async () => {
  // Seen is kept as a time, so marking this one's time would clear the other, which the reader didn't see.
  const publishedAt = new Date();
  await prisma.changelogEntry.createMany({
    data: [
      { projectId: project.id, number: 46, title: "Dark mode", tags: ["NEW"], announced: true, publishedAt },
      { projectId: project.id, number: 47, title: "Faster search", tags: ["FIXED"], announced: true, publishedAt },
    ],
  });
  actAs(await signUp());
  const onlyNew = await changelog(undefined, "new");
  expect(onlyNew).toEqual(expect.objectContaining({ entries: "46–46" }));
  expect(onlyNew).not.toHaveProperty("seen");
  expect(await changelog(undefined, "fixed")).toEqual(expect.objectContaining({ entries: "47–47", seen: publishedAt.toISOString() }));
});

/**
 * The changelog's email box: "form" (Get updates by email), or the line said instead, its link as "[text](href)". On the
 * list, or with `entry` on that entry's own page.
 */
async function emailBox(entry?: number) {
  const props = {
    params: Promise.resolve({ project: project.slug, ...(entry && { number: String(entry) }) }),
    searchParams: Promise.resolve({}),
  } as never;
  const text = (node: ReactNode): string =>
    Array.isArray(node)
      ? node.map(text).join("")
      : isValidElement<{ children?: ReactNode; href?: string }>(node)
        ? node.props.href ? `[${text(node.props.children)}](${node.props.href})` : text(node.props.children)
        : typeof node === "string" || typeof node === "number" ? String(node) : "";
  let box: string | undefined;
  const walk = (node: ReactNode): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (isValidElement<{ children?: ReactNode }>(node)) {
      if (node.type === ChangelogSubscribe) {
        box = "form";
      } else if (node.type === "p" && text(node).includes("(/account)")) {
        box = text(node);
      } else {
        walk(node.props.children);
      }
    }
  };
  walk((await (entry ? ChangelogEntryPage(props) : ChangelogPage(props))) as ReactNode);
  return box;
}

test("the email box agrees with the reader's Account: the form signed out or not getting it; once they do, or turned emails off, where they stand on an entry's page and nothing on the list", async () => {
  onPortalHost(project.slug);
  expect(await emailBox()).toBe("form");
  // An entry's own page ends with the same box.
  expect(await emailBox(1)).toBe("form");
  const reader = await signUp("Reader");
  await prisma.user.update({ where: { id: reader.id }, data: { emailVerified: true } });
  actAs(reader);
  expect(await emailBox()).toBe("form");
  // Subscribed but not confirmed yet: nothing is sent, so still the form (as Account's switch is off).
  const email = reader.email.toLowerCase();
  await prisma.changelogSubscriber.create({ data: { projectId: project.id, email } });
  expect(await emailBox()).toBe("form");
  await prisma.changelogSubscriber.update({ where: { projectId_email: { projectId: project.id, email } }, data: { confirmedAt: new Date() } });
  // The list has no Subscribe for them then, and no line either (their Account has the switch).
  expect(await emailBox()).toBeUndefined();
  expect(await emailBox(1)).toBe(`The changelog entries ${project.name} emails to subscribers go to ${email}. [Manage](/account)`);
  // The project's email paused (where projects are paused at all): it goes once they're resumed, as Account's switch stays on.
  vi.stubEnv("BILLING_CONFIG", billingFile());
  await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: new Date() } });
  expect(await emailBox(1)).toBe(
    `The changelog entries ${project.name} emails to subscribers go to ${email} once ${project.name}'s emails, paused for now, are resumed. [Manage](/account)`,
  );
  vi.unstubAllEnvs();
  await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: null } });
  // All of the project's emails turned off: that wins, said as the subscription pages say it.
  await prisma.emailOptOut.create({ data: { projectId: project.id, userId: reader.id } });
  expect(await emailBox()).toBeUndefined();
  expect(await emailBox(1)).toBe(`You've turned off all of ${project.name}'s emails, so its changelog isn't emailed to ${email} either. [Manage](/account)`);
  // Only to whoever proved the address is theirs: unproven, the form.
  await prisma.user.update({ where: { id: reader.id }, data: { emailVerified: false } });
  expect(await emailBox()).toBe("form");
  // Another account's opt-out at their address (one the project's sign-on gives it) isn't theirs to undo: the form.
  await prisma.user.update({ where: { id: reader.id }, data: { emailVerified: true } });
  await prisma.emailOptOut.deleteMany({ where: { userId: reader.id } });
  const other = await signUp("Other");
  await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: "user-1", userId: other.id, email } });
  await prisma.emailOptOut.create({ data: { projectId: project.id, userId: other.id } });
  expect(await emailBox()).toBe("form");
});

test("where there's no email box (no email here, or the project can't email its changelog), an entry's page ends without an empty section for it", async () => {
  onPortalHost(project.slug);
  vi.stubEnv("SMTP_HOST", "");
  expect(await emailBox(1)).toBeUndefined();
  const page = (await ChangelogEntryPage({ params: Promise.resolve({ project: project.slug, number: "1" }), searchParams: Promise.resolve({}) } as never)) as ReactNode;
  // A ruled-off section with nothing in it.
  const emptySection = (node: ReactNode): boolean =>
    Array.isArray(node)
      ? node.some(emptySection)
      : isValidElement<{ children?: ReactNode; className?: string }>(node) &&
        ((typeof node.type === "string" && /\bborder-t\b/.test(node.props.className ?? "") && node.props.children == null) || emptySection(node.props.children));
  expect(emptySection(page)).toBe(false);
  vi.unstubAllEnvs();
});

test("an entry's page has its sections beside it (On this page), as an article's, with two or more headings; with fewer, none", async () => {
  onPortalHost(project.slug);
  /** The entry's address (its slug), which its title's id is made from. */
  let address = "";
  /** What "On this page" lists on entry 1's page with these headings; undefined without it. */
  const sections = async (...headings: string[]) => {
    await prisma.changelogEntry.updateMany({
      where: { projectId: project.id, number: 1 },
      data: { content: { type: "doc", content: headings.map((text) => ({ type: "heading", attrs: { level: 2 }, ...(text && { content: [{ type: "text", text }] }) })) } },
    });
    let listed: unknown;
    const walk = (node: ReactNode): void => {
      if (Array.isArray(node)) {
        node.forEach(walk);
      } else if (isValidElement<{ children?: ReactNode; headings?: unknown; entry?: { slug: string } }>(node)) {
        if (node.type === OnThisPage) {
          listed = node.props.headings;
        } else if (node.type === ChangelogEntryView) {
          address = node.props.entry!.slug;
        } else {
          walk(node.props.children);
        }
      }
    };
    walk((await ChangelogEntryPage({ params: Promise.resolve({ project: project.slug, number: "1" }), searchParams: Promise.resolve({}) } as never)) as ReactNode);
    return listed;
  };
  expect(await sections("Columns")).toBeUndefined();
  // A heading left empty isn't a section: with one other, none; with two, those (their ids as the text has them).
  expect(await sections("Columns", "")).toBeUndefined();
  expect(await sections("", "Columns", "Filters")).toEqual([
    { id: "columns", text: "Columns", level: 2 },
    { id: "filters", text: "Filters", level: 2 },
  ]);
  expect(await sections("Columns", "Filters")).toEqual([
    { id: "columns", text: "Columns", level: 2 },
    { id: "filters", text: "Filters", level: 2 },
  ]);
  // A section named as the page's comments heading doesn't take its id (where focus goes once a comment is deleted).
  expect(await sections("Entry comments", "Filters")).not.toContainEqual(expect.objectContaining({ id: COMMENTS_HEADING }));
  // Nor one named as the entry's title is ("Entry", then its address's words) the title's.
  expect(await sections(`Entry ${address.replaceAll("-", " ")}`, "Filters")).not.toContainEqual(expect.objectContaining({ id: entryTitleId(address) }));
});

test("an entry's page read (changelog.portalEntry, open to any reader at /api/trpc) gives no one's id: each comment says whether it's the team's and the reader's own", async () => {
  const { userId: ownerId } = await prisma.teamMember.findFirstOrThrow({ where: { projectId: project.id }, select: { userId: true } });
  const reader = await signUp("Reader");
  const { id: entryId } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number: 1 }, select: { id: true } });
  for (const authorId of [ownerId, reader.id]) {
    await prisma.changelogComment.create({ data: { entryId, authorId, body: "Nice", content: {} } });
  }
  const comments = async () => {
    const read = await asTheApp((caller) => caller.changelog.portalEntry({ project: project.slug, number: 1 }));
    if ("error" in read) throw new Error(read.error);
    return JSON.stringify(read).includes(ownerId) ? "the owner's id" : read.comments.map(({ team, mine }) => ({ team, mine }));
  };
  expect(await comments()).toEqual([
    { team: true, mine: false },
    { team: false, mine: false },
  ]);
  actAs(reader);
  expect(await comments()).toEqual([
    { team: true, mine: false },
    { team: false, mine: true },
  ]);
});

test("the changelog's reads (open to any reader at /api/trpc) give no one's id, no group's, and no entry for a group to whoever isn't in it", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  const owner = await signUp("Owner");
  const own = await createProject(owner);
  await prisma.project.update({ where: { id: own.id }, data: { plan: "SCALE" } });
  const [reader, fan] = [await signUp("Reader"), await signUp("Fan")];
  // A published entry with a reader's comment and someone's reaction; and one for a group of readers only.
  const entry = await prisma.changelogEntry.create({ data: { projectId: own.id, number: 1, title: "Dark mode", publishedAt: new Date(Date.UTC(2026, 0, 2)) } });
  await prisma.changelogComment.create({ data: { entryId: entry.id, authorId: reader.id, body: "Love it", content: {} } });
  await prisma.changelogReaction.create({ data: { entryId: entry.id, userId: fan.id, kind: "TADA" } });
  const group = await prisma.readerGroup.create({ data: { projectId: own.id, key: "enterprise", name: "Enterprise" } });
  const forGroup = await prisma.changelogEntry.create({ data: { projectId: own.id, number: 2, title: "Audit log export", publishedAt: new Date(Date.UTC(2026, 0, 3)) } });
  await prisma.changelogEntryGroup.create({ data: { entryId: forGroup.id, groupId: group.id } });
  onPortalHost(own.slug);

  const caller = async () => createCaller(await requestContext(new Headers({ host: request.host, ...(request.cookie && { cookie: request.cookie }) })));
  actAs(null);
  const signedOut = await caller();
  const read = JSON.stringify([
    await signedOut.changelog.portalList({ project: own.slug, page: 1 }),
    await signedOut.changelog.portalMenu({ project: own.slug }),
    await signedOut.changelog.portalEntry({ project: own.slug, number: 1 }),
    await signedOut.changelog.portalByEmail({ project: own.slug }),
  ]);
  expect(read).toContain("Dark mode");
  for (const hidden of [owner.id, reader.id, fan.id, group.id, "Audit log export"]) {
    expect(read).not.toContain(hidden);
  }
  // The team reads the group's entry: it says it's for some groups, never which.
  actAs(owner);
  const theirs = await (await caller()).changelog.portalEntry({ project: own.slug, number: 2 });
  expect(theirs.listing.forGroups).toBe(true);
  expect(JSON.stringify(theirs)).not.toContain(group.id);
});

test("each read returns what its output says in every shape it has (checked fails one that doesn't): a signed-in reader, an entry with everything", async () => {
  const owner = await signUp("Owner");
  const own = await createProject(owner);
  const reader = await signUp("Reader");
  // An announced entry with a cover, a tag, a linked idea, a reaction of the reader's, and comments: the reader's, and one
  // the owner wrote on the portal as a reader (asReader), which isn't marked the team's.
  const cover = await prisma.media.create({ data: { projectId: own.id, uploaderId: owner.id, size: 10, status: "READY", width: 1200, height: 600 } });
  const entry = await prisma.changelogEntry.create({
    data: { projectId: own.id, number: 1, title: "Dark mode", tags: ["NEW"], announced: true, coverId: cover.id, publishedAt: new Date() },
  });
  const board = await prisma.board.findFirstOrThrow({ where: { projectId: own.id } });
  const idea = await prisma.post.create({ data: { projectId: own.id, boardId: board.id, authorId: reader.id, number: 1, title: "Night theme", status: "COMPLETED" } });
  await prisma.changelogEntryPost.create({ data: { entryId: entry.id, postId: idea.id } });
  await prisma.changelogReaction.create({ data: { entryId: entry.id, userId: reader.id, kind: "HEART" } });
  await prisma.changelogComment.create({ data: { entryId: entry.id, authorId: owner.id, body: "Thanks", content: {}, asReader: true } });
  await prisma.changelogComment.create({ data: { entryId: entry.id, authorId: reader.id, body: "Love it", content: {} } });
  // Uploads on (placeholders: nothing here reaches them).
  for (const name of ["MEDIA_S3_ENDPOINT", "MEDIA_S3_BUCKET", "MEDIA_S3_ACCESS_KEY_ID", "MEDIA_S3_SECRET_ACCESS_KEY"]) {
    vi.stubEnv(name, name === "MEDIA_S3_ENDPOINT" ? "http://127.0.0.1:9" : "placeholder");
  }
  onPortalHost(own.slug);
  actAs(reader);
  const caller = createCaller(await requestContext(new Headers({ host: request.host, cookie: request.cookie })));
  const [list, menu, page] = await Promise.all([
    caller.changelog.portalList({ project: own.slug, page: 1 }),
    caller.changelog.portalMenu({ project: own.slug }),
    caller.changelog.portalEntry({ project: own.slug, number: 1 }),
  ]);
  // Each shape is there to be checked.
  expect(list).toMatchObject({ announced: { slug: "1" }, signedIn: true, dates: [{ tags: ["NEW"] }] });
  expect(list.entries[0]).toMatchObject({ cover: { type: "doc" }, posts: [{ title: "Night theme" }], reacted: ["heart"] });
  expect(Object.keys(list.media ?? {})).not.toHaveLength(0);
  expect(menu.entries).toMatchObject([{ slug: "1", title: "Dark mode" }]);
  expect(page).toMatchObject({ commenter: true, you: { name: "Reader" }, listing: { shareImage: { width: 1200 } } });
  expect(page.comments.map(({ team, mine }) => ({ team, mine }))).toEqual([
    { team: false, mine: false },
    { team: false, mine: true },
  ]);
});

test("the changelog's search description names the project, not the portal's SEO title", async () => {
  onPortalHost(project.slug);
  await prisma.project.update({ where: { id: project.id }, data: { seoTitle: "Help Center & Roadmap" } });
  const shell = await createCaller(await requestContext(new Headers({ host: request.host }))).portal.shell({});
  // The SEO title is in force: the shell names the portal by it.
  expect(shell.name).toBe("Help Center & Roadmap");
  const { description } = await changelogMetadata();
  expect(description).toContain(project.name);
  expect(description).not.toContain("Help Center");
});
