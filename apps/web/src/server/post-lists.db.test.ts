import { Prisma, prisma } from "@tuti/db";
import { billingFile } from "@tuti/testkit";
import pg from "pg";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { PostShipped, PostsLike, PostVoters, VOTERS_NAMED } from "@/components/post-sidebar";

import type { GroupCondition } from "@tuti/shared/group-conditions";
import { parsePostFilters, TEAM_SORTS } from "@/lib/post-filters";
import { numberPropertyNames } from "@/server/operations/groups";
import { actAs, callerNow, createProject, signUp } from "@/test/helpers";
import { widgetIdeas } from "@/test/widget-panel";

import { boardPosts, boardStatusCounts, boardsWithCounts, howShipped, MAX_LISTED, postNeighbours, postsLike, postsLikeConversation, postVoters, teamPostCounts, teamPosts, voterTotals } from "./post-lists";
import { SIGNED_OUT_VIEWER, TEAM_VIEWER } from "./post-visibility";

/** How many voters a post's sidebar lists. */
const VOTERS_SHOWN = 10;

test("lists of 120 posts are read in full, a page of 50 at a time", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const board = project.boards[0]!;
  // One statement: the same createdAt and votes for all, so only the order's last tiebreak tells them apart.
  await prisma.post.createMany({
    data: Array.from({ length: 120 }, (_, i) => ({
      projectId: project.id,
      boardId: board.id,
      authorId: owner.id,
      number: i + 1,
      title: `Idea ${i + 1}`,
    })),
  });

  for (const list of [
    (page: string, sort: string) => teamPosts(project.id, parsePostFilters({ page, sort }, TEAM_SORTS)),
    (page: string, sort: string) => boardPosts(board, parsePostFilters({ page, sort }, TEAM_SORTS), { team: false, userId: owner.id }),
  ]) {
    for (const sort of ["top", "new", "trending"]) {
      const pages = [await list("1", sort), await list("2", sort), await list("3", sort)];
      expect(pages.map(({ posts, more }) => [posts.length, more])).toEqual([
        [50, true],
        [100, true],
        [120, false],
      ]);
      // Each page starts with the one before it, and the last has every post once.
      expect(pages[1]!.posts.slice(0, 50)).toEqual(pages[0]!.posts);
      expect(new Set(pages[2]!.posts.map((post) => post.number)).size).toBe(120);
    }
  }
});

test("a portal board's list is planned for the posts it has, not for one, where a server's posts are on few boards", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const board = project.boards[0]!;
  await prisma.post.createMany({
    data: Array.from({ length: 300 }, (_, i) => ({ projectId: project.id, boardId: board.id, authorId: owner.id, number: i + 1, title: `Idea ${i + 1}` })),
  });
  // The list's own query, as it's sent.
  const queryRaw = vi.spyOn(prisma, "$queryRaw");
  await boardPosts(board, parsePostFilters({}, TEAM_SORTS, "trending"), SIGNED_OUT_VIEWER);
  const [strings, ...values] = queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
  queryRaw.mockRestore();
  await prisma.$executeRaw`ANALYZE`;
  const rows = await prisma.$queryRaw<{ "QUERY PLAN": string }[]>`EXPLAIN ${Prisma.sql(strings, ...values)}`;
  const plan = rows.map((row) => row["QUERY PLAN"]).join("\n");
  // Expecting next to none, Postgres would read this week's votes again for each post.
  expect(Number(plan.match(/Sort .*rows=(\d+)/)![1]), plan).toBeGreaterThan(100);
});

test("however far a list is loaded, one request lists at most 1,000 posts, the last of those pages", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const board = project.boards[0]!;
  await prisma.post.createMany({
    data: Array.from({ length: MAX_LISTED + 120 }, (_, i) => ({
      projectId: project.id,
      boardId: board.id,
      authorId: owner.id,
      number: i + 1,
      title: `Idea ${i + 1}`,
      createdAt: new Date(Date.UTC(2026, 0, 1) + i * 1000),
    })),
  });
  // Newest first: page 22 ends at the 1,100th newest post (number 21) and starts 1,000 before it.
  const far = await boardPosts(board, parsePostFilters({ page: "22", sort: "new" }), SIGNED_OUT_VIEWER);
  expect([far.posts.length, far.posts[0]!.number, far.posts.at(-1)!.number, far.more]).toEqual([1000, 1020, 21, true]);
  // The last page has the oldest; a page far past the end reads nothing, rather than every post.
  const last = await teamPosts(project.id, parsePostFilters({ page: "23", sort: "new" }));
  expect([last.posts.length, last.posts.at(-1)!.number, last.more]).toEqual([970, 1, false]);
  const past = await teamPosts(project.id, parsePostFilters({ page: "100000", sort: "new" }));
  expect([past.posts.length, past.more]).toEqual([0, false]);
});

test("Feedback and a portal board: a tab's posts, words found in titles and descriptions, Trending by this week's votes, and the tabs' counts", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const ideas = project.boards[0]!;
  const bugs = await prisma.board.create({ data: { projectId: project.id, slug: "bugs", name: "Bugs" } });
  const post = (number: number, title: string, data: { body?: string; status?: "OPEN" | "PLANNED"; voteCount?: number; boardId?: string } = {}) =>
    prisma.post.create({ data: { projectId: project.id, boardId: ideas.id, authorId: owner.id, number, title, ...data } });
  const dark = await post(1, "Dark mode", { voteCount: 5 });
  const exports = await post(2, "Exports", { body: "CSV for 50% of the reports", voteCount: 2 });
  const sso = await post(3, "SSO", { status: "PLANNED", voteCount: 1 });
  const crash = await post(4, "Crash on save", { boardId: bugs.id, voteCount: 0 });
  // Night theme was merged into Dark mode: it isn't listed (in no list below). Crash may duplicate Dark mode.
  await post(5, "Night theme", { voteCount: 9 }).then((p) => prisma.post.update({ where: { id: p.id }, data: { duplicateOfId: dark.id } }));
  await prisma.duplicateSuggestion.create({ data: { projectId: project.id, postId: crash.id, originalId: dark.id, similarity: 0.9 } });
  // This week: two votes for SSO, one for Exports; Dark mode's are older.
  const voters = await Promise.all(["Vera", "Val"].map((name) => signUp(name)));
  await prisma.vote.createMany({
    data: [
      { projectId: project.id, postId: sso.id, userId: voters[0]!.id },
      { projectId: project.id, postId: sso.id, userId: voters[1]!.id },
      { projectId: project.id, postId: exports.id, userId: voters[0]!.id },
      { projectId: project.id, postId: dark.id, userId: voters[1]!.id, createdAt: new Date(Date.now() - 10 * 86_400_000) },
    ],
  });
  // Feedback's list, as its page reads it.
  actAs(owner);
  const caller = await callerNow();
  type ListInput = Omit<Parameters<typeof caller.feedback.list>[0], "project">;
  const list = (input: ListInput = {}) => caller.feedback.list({ project: project.slug, ...input });
  const titles = async (input: ListInput = {}) => (await list(input)).posts.map((p) => p.title);

  expect(await titles({ status: "OPEN" })).toEqual(["Dark mode", "Exports", "Crash on save"]);
  expect(await titles({ sort: "trending" })).toEqual(["SSO", "Exports", "Dark mode", "Crash on save"]);
  expect(await titles({ sort: "trending", status: "OPEN", board: ideas.slug })).toEqual(["Exports", "Dark mode"]);
  // A board the project has no longer (an old link): every board's.
  expect(await titles({ status: "OPEN", board: "gone" })).toEqual(["Dark mode", "Exports", "Crash on save"]);
  // In the description, any case; % is the character, not "anything".
  expect(await titles({ q: "csv" })).toEqual(["Exports"]);
  expect(await titles({ q: "50%" })).toEqual(["Exports"]);
  expect(await titles({ q: "5%" })).toEqual([]);
  expect(await titles({ sort: "trending", q: "50%" })).toEqual(["Exports"]);
  // Each word on its own, in the title or the description: "exports" in one, "reports" in the other.
  expect(await titles({ q: "exports reports" })).toEqual(["Exports"]);
  expect(await titles({ q: "  reports   EXPORTS " })).toEqual(["Exports"]);
  expect(await titles({ q: "exports dark" })).toEqual([]);
  expect(await titles({ duplicates: true })).toEqual(["Crash on save"]);
  expect(await titles({ sort: "trending", duplicates: true })).toEqual(["Crash on save"]);
  expect((await list()).posts.map((p) => [p.title, p.possibleDuplicate])).toEqual([
    ["Dark mode", false],
    ["Exports", false],
    ["SSO", false],
    ["Crash on save", true],
  ]);

  const { counts } = await list();
  expect([counts.statuses.OPEN, counts.statuses.PLANNED, counts.statuses.COMPLETED, counts.all, counts.duplicates]).toEqual([3, 1, 0, 4, 1]);
  const searched = (await list({ q: "O", board: ideas.slug })).counts;
  expect([searched.statuses.OPEN, searched.statuses.PLANNED, searched.all, searched.duplicates]).toEqual([2, 1, 3, 0]);

  // A portal board: its own posts in the same orders, searched in the statuses it lists.
  const listed = async (params: Record<string, string>, options = {}) => (await boardPosts(ideas, parsePostFilters(params, TEAM_SORTS), SIGNED_OUT_VIEWER, options)).posts.map((p) => p.title);
  expect(await listed({})).toEqual(["Dark mode", "Exports", "SSO"]);
  expect(await listed({ sort: "trending" })).toEqual(["SSO", "Exports", "Dark mode"]);
  expect(await listed({ sort: "trending" }, { statuses: ["OPEN"] })).toEqual(["Exports", "Dark mode"]);
  expect(await listed({}, { q: "csv" })).toEqual(["Exports"]);
  expect(await listed({}, { q: "exports csv" })).toEqual(["Exports"]);
  expect(await listed({}, { q: "s", statuses: ["PLANNED"] })).toEqual(["SSO"]);
});

test("Feedback's Awaiting approval lists and counts the held posts; the other tabs only the published ones, each count its rows", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const ideas = project.boards[0]!;
  const bugs = await prisma.board.create({ data: { projectId: project.id, slug: "bugs", name: "Bugs" } });
  const post = (number: number, title: string, data: { heldAt?: Date; boardId?: string } = {}) =>
    prisma.post.create({ data: { projectId: project.id, boardId: ideas.id, authorId: owner.id, number, title, ...data } });
  await post(1, "Dark mode");
  await post(2, "Spam", { heldAt: new Date() });
  await post(3, "Crash", { heldAt: new Date(), boardId: bugs.id });
  actAs(owner);
  const caller = await callerNow();
  const list = (input: { held?: boolean; board?: string } = {}) => caller.feedback.list({ project: project.slug, ...input });

  expect((await list({ held: true })).posts.map((p) => [p.title, p.held])).toEqual([
    ["Crash", true],
    ["Spam", true],
  ]);
  expect((await list({ held: true, board: ideas.slug })).posts.map((p) => p.title)).toEqual(["Spam"]);
  const { counts, posts } = await list();
  expect(posts.map((p) => [p.title, p.held])).toEqual([["Dark mode", false]]);
  expect([counts.all, counts.statuses.OPEN, counts.held]).toEqual([1, 1, 2]);
  expect((await caller.feedback.list({ project: project.slug, status: "OPEN" })).posts.map((p) => p.title)).toEqual(["Dark mode"]);
  expect((await list({ board: bugs.slug })).counts.held).toBe(1);
  // The menu's and All boards' counts are of what each board lists: none held.
  expect((await caller.feedback.menu({ project: project.slug })).boards.map((b) => [b.slug, b.posts])).toEqual([
    [ideas.slug, 1],
    ["bugs", 0],
  ]);
  // Bugs' only post is held: it lists none, but it isn't empty, so it can't be deleted (boards.delete refuses).
  expect((await caller.boards.page({ project: project.slug })).boards.map((b) => [b.slug, b.posts, b.held])).toEqual([
    [ideas.slug, 1, 1],
    ["bugs", 0, 1],
  ]);
  await expect(caller.boards.delete({ project: project.slug, board: bugs.id })).rejects.toMatchObject({ code: "CONFLICT" });
});

test("a board or author deleted while a list reads its ideas (their ids, the posts, then their boards and authors) is gone from the list, not an error", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const ideas = project.boards[0]!;
  let number = 0;
  const post = (title: string, boardId = ideas.id, authorId = owner.id) => prisma.post.create({ data: { projectId: project.id, boardId, authorId, number: ++number, title } });
  await post("Dark mode");
  actAs(owner);
  const caller = await callerNow();
  const lists = {
    team: async () => (await caller.feedback.list({ project: project.slug })).posts.map((p) => [p.title, p.board]),
    widget: async () => (await widgetIdeas(project.slug, null)).map((p) => [p.title, p.board.slug]),
  };
  // Each deleted (its ideas with it) just as Prisma reads the posts' boards, or their authors: a query of its own.
  const gone = {
    board: async () => {
      const bugs = await prisma.board.create({ data: { projectId: project.id, slug: `bugs-${number}`, name: "Bugs" } });
      await post("Crash", bugs.id);
      return { table: "board", remove: () => prisma.board.delete({ where: { id: bugs.id } }) };
    },
    author: async () => {
      const leaving = await signUp("Leaving");
      await post("Their idea", ideas.id, leaving.id);
      return { table: "user", remove: () => prisma.user.delete({ where: { id: leaving.id } }) };
    },
  };
  for (const [list, read] of Object.entries(lists)) {
    for (const [what, make] of Object.entries(gone)) {
      const { table, remove } = await make();
      const query = pg.Client.prototype.query;
      let removed = false;
      const spy = vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (this: pg.Client, ...args: Parameters<typeof query>) {
        const sql = typeof args[0] === "string" ? args[0] : (args[0] as { text?: string }).text;
        if (removed || !sql?.includes(`FROM "public"."${table}" WHERE "public"."${table}"."id" IN (`)) {
          return query.apply(this, args);
        }
        removed = true;
        return remove().then(() => query.apply(this, args));
      } as typeof query);
      try {
        expect([list, what, await read(), removed]).toEqual([list, what, [["Dark mode", list === "team" ? ideas.name : ideas.slug]], true]);
      } finally {
        spy.mockRestore();
      }
    }
  }
});

test("a portal board's sidebar counts each board's ideas not done yet, and Mine lists only what they posted or voted for", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const ideas = project.boards[0]!;
  const bugs = await prisma.board.create({ data: { projectId: project.id, slug: "bugs", name: "Bugs" } });
  const [mia, max] = await Promise.all(["Mia", "Max"].map((name) => signUp(name)));
  let number = 0;
  const post = (title: string, data: { authorId?: string; status?: "OPEN" | "PLANNED" | "COMPLETED" | "CLOSED"; boardId?: string } = {}) =>
    prisma.post.create({ data: { projectId: project.id, boardId: ideas.id, authorId: owner.id, number: ++number, title, ...data } });
  const dark = await post("Dark mode", { authorId: mia!.id });
  const sso = await post("SSO", { status: "PLANNED" });
  await post("Exports", { authorId: max!.id });
  await post("Calendar", { status: "COMPLETED", authorId: mia!.id });
  await post("Never", { status: "CLOSED" });
  await post("Crash", { boardId: bugs.id, authorId: mia!.id });
  // Merged into Dark mode: no longer an idea of its own, nor on anyone's list.
  await post("Night theme", { authorId: mia!.id }).then((p) => prisma.post.update({ where: { id: p.id }, data: { duplicateOfId: dark.id } }));
  await prisma.vote.createMany({
    data: [
      { projectId: project.id, postId: sso.id, userId: mia!.id },
      { projectId: project.id, postId: dark.id, userId: max!.id },
    ],
  });
  // Another project's board and ideas aren't counted.
  const other = await createProject(await signUp("Other"));
  await prisma.post.create({ data: { projectId: other.id, boardId: other.boards[0]!.id, authorId: mia!.id, number: 1, title: "Elsewhere" } });

  // Open, under review, planned and in progress count; completed, closed and merged ones don't. Oldest board first.
  expect((await boardsWithCounts(project.id, SIGNED_OUT_VIEWER)).map((board) => [board.name, board._count.posts])).toEqual([
    [ideas.name, 3],
    ["Bugs", 1],
  ]);
  // The board's status menu: each status's ideas on it, merged ones and the other board's left out.
  expect(await boardStatusCounts(ideas.id, SIGNED_OUT_VIEWER)).toEqual({ OPEN: 2, PLANNED: 1, COMPLETED: 1, CLOSED: 1 });
  const mine = async (userId: string, options = {}) =>
    (await boardPosts(ideas, parsePostFilters({}, TEAM_SORTS, "new"), { team: false, userId: userId ?? null }, { mine: true, ...options })).posts.map((p) => p.title);
  // Hers: posted (shipped too) or voted for, on this board, newest first; not Max's, nor the merged one, nor the other board's.
  expect(await mine(mia!.id)).toEqual(["Calendar", "SSO", "Dark mode"]);
  expect(await mine(max!.id)).toEqual(["Exports", "Dark mode"]);
  expect(await mine(max!.id, { q: "dark" })).toEqual(["Dark mode"]);
  expect(await mine(owner.id, { statuses: ["CLOSED"] })).toEqual(["Never"]);
  // Without Mine, everyone's.
  expect((await boardPosts(ideas, parsePostFilters({}, TEAM_SORTS, "new"), { team: false, userId: mia!.id })).posts).toHaveLength(5);
});

test("Who's asking: each post's voters' total of the number property the team picks, and the posts a group voted for", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  actAs(owner);
  const board = project.boards[0]!;
  const post = (number: number, title: string) => prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: owner.id, number, title } });
  const [sso, exports, quiet] = [await post(1, "SSO"), await post(2, "Exports"), await post(3, "Quiet")];
  // Three of the app's users: two paying (mrr), one on the free plan with mrr as text, which isn't counted.
  const user = async (name: string, properties: Record<string, unknown>) => {
    const { id } = await signUp(name);
    await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: name, userId: id, properties: properties as object } });
    return id;
  };
  const acme = await user("Acme", { mrr: 1200.5, plan: "enterprise" });
  const bolt = await user("Bolt", { mrr: 300, plan: "pro" });
  const free = await user("Free", { mrr: "none", plan: "free" });
  // Signed in to the portal with their own account, the address the app gave Cora (verified, in capitals): Cora's properties.
  const cora = await signUp("Cora");
  await prisma.user.update({ where: { id: cora.id }, data: { email: cora.email.toUpperCase(), emailVerified: true } });
  const coraApp = (await signUp("Cora (app)")).id;
  await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: "cora", userId: coraApp, email: cora.email.toLowerCase(), properties: { mrr: 99, plan: "pro" } } });
  // Dan's own account has an enterprise user's address too, never verified: it isn't theirs.
  const dan = await signUp("Dan", undefined, { verified: false });
  await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: "dan", userId: (await signUp("Dan (app)")).id, email: dan.email.toLowerCase(), properties: { mrr: 700, plan: "enterprise" } } });
  // The owner's address is one of the app's users too (an enterprise one): the team's votes don't count as theirs.
  await prisma.user.update({ where: { id: owner.id }, data: { emailVerified: true } });
  await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: "olive", userId: (await signUp("Olive (app)")).id, email: owner.email.toLowerCase(), properties: { mrr: 5000, plan: "enterprise" } } });
  await prisma.vote.createMany({
    data: [
      { projectId: project.id, postId: sso.id, userId: acme },
      { projectId: project.id, postId: sso.id, userId: bolt },
      { projectId: project.id, postId: quiet.id, userId: cora.id },
      // Cora again, signed in by the app: the same user of the project, counted once.
      { projectId: project.id, postId: quiet.id, userId: coraApp },
      { projectId: project.id, postId: exports.id, userId: free },
      { projectId: project.id, postId: exports.id, userId: dan.id },
      // Only with their own account, not the app's.
      { projectId: project.id, postId: exports.id, userId: cora.id },
      { projectId: project.id, postId: quiet.id, userId: owner.id },
    ],
  });

  // Picked in Settings → Feedback → Feedback, from the number properties.
  expect(await numberPropertyNames(project.id)).toEqual(["mrr"]);
  // Up to a thousand number properties are offered (past 200, the old cap); an app naming one per user can't send more.
  await prisma.ssoIdentity.create({
    data: { projectId: project.id, externalId: "many", userId: (await signUp("Many")).id, properties: Object.fromEntries(Array.from({ length: 1100 }, (_, i) => [`p${String(i).padStart(4, "0")}`, i])) },
  });
  const names = await numberPropertyNames(project.id);
  expect([names.length, names.includes("mrr"), names.includes("p0250")]).toEqual([1000, true, true]);
  await prisma.ssoIdentity.deleteMany({ where: { projectId: project.id, externalId: "many" } });
  // As Settings → Feedback saves it (project.update), as the signed-in admin.
  const caller = await callerNow();
  await caller.project.update({ project: project.slug, askingProperty: "mrr" });
  await expect(caller.project.update({ project: project.slug, askingProperty: " " })).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Pick one of your users' properties" });
  // And the page reads it back, with the users' number properties.
  expect(await caller.settings.asking({ project: project.slug })).toMatchObject({ property: "mrr", properties: ["mrr"], boards: project.boards.length, setup: { widget: false, sso: false } });
  // Its setup steps (Feedback › General's) are done as Home's are: the widget seen on a site, single sign-on's secret made.
  await prisma.project.update({ where: { id: project.id }, data: { widgetSeenAt: new Date(), ssoSecret: "secret" } });
  expect((await caller.settings.asking({ project: project.slug })).setup).toMatchObject({ widget: true, sso: true });
  expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).askingProperty).toBe("mrr");
  const totals = await voterTotals(project.id, "mrr", [sso.id, exports.id, quiet.id]);
  expect(new Map(totals)).toEqual(new Map([[sso.id, 1500.5], [exports.id, 99], [quiet.id, 99]]));
  expect(await voterTotals(project.id, null, [sso.id])).toEqual(new Map());

  // Voted for by the paying ones: SSO, and Exports and Quiet (Cora); by enterprise: SSO; by free: Exports. The tab counts follow.
  const titles = async (conditions: GroupCondition[], match: "all" | "any" = "all") =>
    (await teamPosts(project.id, parsePostFilters({}), { group: { match, conditions } })).posts.map((p) => p.title);
  expect(await titles([{ property: "plan", op: "is_any_of", value: ["enterprise", "pro"] }])).toEqual(["Quiet", "Exports", "SSO"]);
  expect(await titles([{ property: "plan", op: "is", value: "enterprise" }])).toEqual(["SSO"]);
  expect(await titles([{ property: "plan", op: "is", value: "free" }])).toEqual(["Exports"]);
  expect(await titles([{ property: "plan", op: "is", value: "enterprise" }, { property: "plan", op: "is", value: "free" }], "any")).toEqual(["Exports", "SSO"]);
  expect((await teamPosts(project.id, parsePostFilters({ sort: "trending" }, TEAM_SORTS), { group: { match: "all", conditions: [{ property: "plan", op: "is", value: "free" }] } })).posts.map((p) => p.title)).toEqual(["Exports"]);
  const all = async (value: string) => (await teamPostCounts(project.id, { group: { match: "all", conditions: [{ property: "plan", op: "is", value }] } })).all;
  expect([await all("free"), await all("enterprise"), await all("pro"), await all("none")]).toEqual([1, 1, 3, 0]);
});

test("a reader group's posts are found from its people's votes, read once, in a project newer than Postgres's statistics too", async () => {
  const owner = await signUp("Owner");
  /** 60 posts and 40 users, half on Pro, who each voted for every post. */
  const fill = async () => {
    const { id: projectId, boards } = await createProject(owner);
    const people = Array.from({ length: 40 }, (_, i) => ({ id: `${projectId}-${i}`, name: "Someone", email: `e2e-${projectId}-${i}@example.com` }));
    await prisma.user.createMany({ data: people });
    await prisma.ssoIdentity.createMany({ data: people.map(({ id, email }, i) => ({ projectId, externalId: id, userId: id, email, properties: { plan: i % 2 ? "pro" : "free" } })) });
    const posts = await prisma.post.createManyAndReturn({
      data: Array.from({ length: 60 }, (_, i) => ({ projectId, boardId: boards[0]!.id, authorId: owner.id, number: i + 1, title: `Idea ${i}` })),
      select: { id: true },
    });
    await prisma.vote.createMany({ data: posts.flatMap((post) => people.map(({ id }) => ({ projectId, postId: post.id, userId: id }))) });
    return projectId;
  };
  await fill();
  // From here on Postgres knows that project alone: its own look at the tables, now and then, stays off.
  for (const table of ["vote", "post", "sso_identity"]) {
    await prisma.$executeRaw`ALTER TABLE ${Prisma.raw(table)} SET (autovacuum_enabled = false)`;
  }
  await prisma.$executeRaw`ANALYZE`;
  const projectId = await fill();

  // The list's and the tab counts' own queries, as they're sent.
  const queryRaw = vi.spyOn(prisma, "$queryRaw");
  const group = { match: "all" as const, conditions: [{ property: "plan", op: "is" as const, value: "pro" }] };
  expect((await teamPosts(projectId, parsePostFilters({}), { group })).posts).toHaveLength(50);
  expect((await teamPostCounts(projectId, { group })).all).toBe(60);
  const sent = queryRaw.mock.calls.map(([strings, ...values]) => Prisma.sql(strings as TemplateStringsArray, ...values));
  queryRaw.mockRestore();
  expect(sent).toHaveLength(2);
  for (const query of sent) {
    const [, rows] = await prisma.$transaction([
      // On so few rows Postgres would read every table whole: told not to, unless it has no other way.
      prisma.$executeRaw`SET LOCAL enable_seqscan = off`,
      prisma.$queryRaw<{ "QUERY PLAN": string }[]>`EXPLAIN ${query}`,
    ]);
    const plan = rows.map((row) => row["QUERY PLAN"]).join("\n");
    // The votes by the group's accounts alone, and each post looked up among those voted for.
    expect(plan.match(/\w+ on vote\b/g), plan).toHaveLength(1);
    expect(plan).toMatch(/vote_userId_idx.*\n\s+Index Cond: \("userId" = ANY/);
    expect(plan).toContain("hashed SubPlan");
  }
});

test("Feedback › General's Connect GitHub step: only where the server has GitHub and Code changes and the plan has Code changes; done once connected", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  actAs(owner);
  const github = async () => (await (await callerNow()).settings.asking({ project: project.slug })).setup.github;
  try {
    vi.stubEnv("GITHUB_APP_ID", "");
    expect(await github()).toBeNull();
    // A GitHub App but no AI, so no Code changes: nothing would update a post.
    vi.stubEnv("OPENAI_API_KEY", "");
    for (const name of ["GITHUB_APP_SLUG", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_WEBHOOK_SECRET", "GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY"]) {
      vi.stubEnv(name, "test");
    }
    expect(await github()).toBeNull();
    // With AI (Code changes) too.
    vi.stubEnv("OPENAI_API_KEY", "sk-or-placeholder");
    vi.stubEnv("OPENAI_BASE_URL", "");
    expect(await github()).toBe(false);
    // On a server selling plans, a plan without Code changes: connecting GitHub would update no post.
    vi.stubEnv("BILLING_CONFIG", billingFile((_, plans) => (plans.free.features = [])));
    expect(await github()).toBeNull();
    vi.stubEnv("BILLING_CONFIG", "");
    await prisma.githubInstallation.create({ data: { projectId: project.id, installationId: 700, accountLogin: "acme", createdById: owner.id } });
    expect(await github()).toBe(true);
  } finally {
    vi.unstubAllEnvs();
  }
});

test("a post's voters: their company and number from the project's app, the biggest first, then the latest; the team as itself", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const board = project.boards[0]!;
  const post = await prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: owner.id, number: 1, title: "SSO" } });
  // Signed in through the app (their own identity), with a company and mrr; one without mrr; one the app doesn't know;
  // and one signed in another way, known to the app by their verified address.
  const [ada, ben, cy, dee] = await Promise.all(["Ada", "Ben", "Cy", "Dee"].map((name) => signUp(name)));
  await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: "ada", userId: ada!.id, properties: { company: "Acme", mrr: 120 } } });
  await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: "ben", userId: ben!.id, properties: { company: "Globex" } } });
  await prisma.user.update({ where: { id: dee!.id }, data: { emailVerified: true } });
  await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: "dee", userId: (await signUp("Dee (app)")).id, email: dee!.email.toLowerCase(), properties: { company: "Initech", mrr: 40 } } });
  // The owner's verified address is one of the app's users too, but they vote as the team: no company or number.
  await prisma.user.update({ where: { id: owner.id }, data: { emailVerified: true } });
  await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: "olive", userId: (await signUp("Olive (app)")).id, email: owner.email.toLowerCase(), properties: { company: "Us", mrr: 9000 } } });
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  await prisma.vote.createMany({
    data: [
      { projectId: project.id, postId: post.id, userId: owner.id, createdAt: at(1) },
      { projectId: project.id, postId: post.id, userId: cy!.id, createdAt: at(2) },
      { projectId: project.id, postId: post.id, userId: ben!.id, createdAt: at(3) },
      { projectId: project.id, postId: post.id, userId: ada!.id, createdAt: at(4) },
      { projectId: project.id, postId: post.id, userId: dee!.id, createdAt: at(5) },
    ],
  });
  expect(await postVoters(project.id, "mrr", post.id)).toEqual([
    { userId: ada!.id, name: "Ada", image: null, company: "Acme", value: 120 },
    { userId: dee!.id, name: "Dee", image: null, company: "Initech", value: 40 },
    { userId: owner.id, name: "Olive Owner", image: null, company: null, value: null },
    { userId: cy!.id, name: "Cy", image: null, company: null, value: null },
    { userId: ben!.id, name: "Ben", image: null, company: "Globex", value: null },
  ]);
  // No number chosen: the latest first, companies still shown.
  expect((await postVoters(project.id, null, post.id)).map((v) => [v.name, v.company])).toEqual([["Olive Owner", null], ["Cy", null], ["Ben", "Globex"], ["Ada", "Acme"], ["Dee", "Initech"]]);
  // Only the first few.
  const more = await Promise.all(Array.from({ length: VOTERS_SHOWN }, (_, i) => signUp(`Voter ${i}`)));
  await prisma.vote.createMany({ data: more.map((user) => ({ projectId: project.id, postId: post.id, userId: user.id })) });
  expect(await postVoters(project.id, "mrr", post.id)).toHaveLength(VOTERS_SHOWN);
});

test("what shipped a post: the Autopilot change that completed it, and the changelog entries listing it", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const post = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 1, title: "SSO" } });
  expect(await howShipped(post.id)).toEqual({ change: null, entries: [] });
  const change = (number: number) =>
    prisma.codeChange.create({ data: { projectId: project.id, repoId: 1, repo: "acme/app", number, url: `https://github.com/acme/app/pull/${number}`, title: "SSO", author: "octo", mergedAt: new Date(), state: "READY" } });
  // One that only linked it, one that closes it but wasn't approved, and the one that completed it.
  const linked = await change(7);
  const proposed = await change(8);
  const completed = await change(9);
  await prisma.codeChangeAction.createMany({
    data: [
      { codeChangeId: linked.id, kind: "LINKS", postId: post.id, probability: 0.9, status: "APPLIED", decidedAt: new Date() },
      { codeChangeId: proposed.id, kind: "RESOLVES", postId: post.id, probability: 0.9 },
      { codeChangeId: completed.id, kind: "RESOLVES", postId: post.id, probability: 0.9, status: "APPLIED", decidedAt: new Date() },
    ],
  });
  // Completed by it.
  await prisma.post.update({ where: { id: post.id }, data: { status: "COMPLETED" } });
  // Written in order (February, March, April), published in another (March, then February); April's a draft.
  const day = (n: number) => new Date(Date.UTC(2026, 9, n));
  for (const [number, title, publishedAt] of [[1, "February", day(20)], [2, "March", day(10)], [3, "April", null]] as const) {
    await prisma.changelogEntry.create({ data: { projectId: project.id, number, title, publishedAt, createdAt: day(number), posts: { create: { postId: post.id } } } });
  }
  expect(await howShipped(post.id)).toEqual({
    change: { id: completed.id, repo: "acme/app", number: 9 },
    entries: [
      { number: 3, title: "April", publishedAt: null },
      { number: 1, title: "February", publishedAt: day(20) },
      { number: 2, title: "March", publishedAt: day(10) },
    ],
  });
  // Reopened by hand: it didn't ship after all. Completed again by hand: not that change's either.
  await prisma.postEvent.create({ data: { postId: post.id, from: "COMPLETED", to: "IN_PROGRESS", createdAt: new Date(Date.now() + 1000) } });
  await prisma.post.update({ where: { id: post.id }, data: { status: "IN_PROGRESS" } });
  expect((await howShipped(post.id)).change).toBeNull();
  await prisma.postEvent.create({ data: { postId: post.id, from: "IN_PROGRESS", to: "COMPLETED", createdAt: new Date(Date.now() + 2000) } });
  await prisma.post.update({ where: { id: post.id }, data: { status: "COMPLETED" } });
  expect((await howShipped(post.id)).change).toBeNull();
});

test("a post's sidebar shows them: each voter, how many more, what shipped it and its entries, linked", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const post = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 1, title: "SSO", status: "COMPLETED" } });
  const voters = await Promise.all(Array.from({ length: VOTERS_SHOWN + 2 }, (_, i) => signUp(`Voter ${i}`)));
  await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: "v0", userId: voters[0]!.id, properties: { company: "Acme", mrr: 1200 } } });
  await prisma.vote.createMany({ data: voters.map((user) => ({ projectId: project.id, postId: post.id, userId: user.id })) });
  await prisma.post.update({ where: { id: post.id }, data: { voteCount: voters.length } });
  const change = await prisma.codeChange.create({
    data: { projectId: project.id, repoId: 1, repo: "acme/app", number: 9, url: "https://github.com/acme/app/pull/9", title: "SSO", author: "octo", mergedAt: new Date(), state: "READY" },
  });
  await prisma.codeChangeAction.create({ data: { codeChangeId: change.id, kind: "RESOLVES", postId: post.id, probability: 0.9, status: "APPLIED", decidedAt: new Date() } });
  await prisma.changelogEntry.create({ data: { projectId: project.id, number: 4, title: "March", posts: { create: { postId: post.id } } } });

  const shown = await postVoters(project.id, "mrr", post.id);
  const formats = { mrr: { label: "MRR", format: "money" as const } };
  const html = renderToStaticMarkup(
    createElement(
      Fragment,
      null,
      createElement(PostVoters, { voters: shown, voteCount: voters.length, property: "mrr", formats }),
      createElement(PostShipped, { projectSlug: project.slug, ...(await howShipped(post.id)) }),
    ),
  );
  const text = html.replace(/<[^>]+>/g, "|");
  // The one the app knows first, with their company and number (in the team's name and format for it).
  expect(text).toContain("|Voter 0| · Acme|||$1,200 MRR|");
  // Their faces and "12 voters"; three by name, the rest of those read behind "N more", then "and 2 more" in plain words (the count is on the page, by its title).
  expect(text).toContain("|Voters|");
  // (And the changelog entry, a list item too.)
  expect((html.match(/<li/g) ?? []).length).toBe(VOTERS_SHOWN + 1);
  expect(html.split("<details")[0]!.match(/<li/g)!.length).toBe(VOTERS_NAMED);
  expect(text).toContain(`|${VOTERS_SHOWN + 2 - VOTERS_NAMED} more|`);
  expect(text).toContain("|and 2 more|");
  expect(html).toContain(`href="/app/${project.slug}/code-changes/activity/${change.id}"`);
  expect(text).toContain("|acme/app#9|");
  expect(html).toContain(`href="/app/${project.slug}/changelog/4"`);
  expect(text).toMatch(/March\|+Draft\|/);
});

test("posts like a post: by meaning (its kept embedding), by its title's words, both first; not itself, nor merged ones", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const board = project.boards[0]!;
  const post = (number: number, title: string, extra: object = {}) =>
    prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: owner.id, number, title, ...extra } });
  const dark = await post(1, "Dark mode");
  const night = await post(2, "Night theme for the editor");
  const darkEditor = await post(3, "Dark mode in the editor");
  const merged = await post(4, "Dark mode please", { duplicateOfId: dark.id, status: "CLOSED" });
  await post(5, "Exports");
  // Embeddings as the duplicate job keeps them: the night theme and the dark editor mean the same as dark mode.
  const vector = (x: number) => `[${[x, 1 - x, ...Array<number>(1534).fill(0)].join(",")}]`;
  for (const [id, x] of [[dark.id, 1], [night.id, 0.95], [darkEditor.id, 0.9], [merged.id, 1]] as const) {
    await prisma.$executeRaw`INSERT INTO post_embedding ("postId", "projectId", model, "contentHash", embedding, "updatedAt") VALUES (${id}, ${project.id}, 'test', 'x', ${vector(x)}::vector, now())`;
  }
  // An embedding row that says it's this project's but is another project's post: never shown here.
  const other = await createProject(await signUp("Oscar Other"));
  const theirs = await prisma.post.create({ data: { projectId: other.id, boardId: other.boards[0]!.id, authorId: owner.id, number: 1, title: "Their dark mode" } });
  await prisma.$executeRaw`INSERT INTO post_embedding ("postId", "projectId", model, "contentHash", embedding, "updatedAt") VALUES (${theirs.id}, ${project.id}, 'test', 'x', ${vector(1)}::vector, now())`;
  // Found both ways first (the dark editor), then by meaning (the night theme); not Exports, itself or the merged one.
  const like = await postsLike(project.id, dark, TEAM_VIEWER);
  expect(like.map((p) => p.title)).toEqual(["Dark mode in the editor", "Night theme for the editor"]);
  // The sidebar lists them, linked, with their status and votes.
  const text = renderToStaticMarkup(createElement(PostsLike, { projectSlug: project.slug, posts: like })).replace(/<[^>]+>/g, "|");
  expect(text).toContain("|Dark mode in the editor|");
  expect(text).toContain("|Open|");
  expect(text).toContain("0 votes");
  expect(renderToStaticMarkup(createElement(PostsLike, { projectSlug: project.slug, posts: like }))).toContain(`href="/app/${project.slug}/p/3"`);
});

test("similar ideas under a portal post: those like it still open to votes, with their board; not itself, merged, completed or closed ones, nor another project's", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const board = await prisma.board.create({ data: { projectId: project.id, slug: "editor", name: "Editor" } });
  const post = (number: number, title: string, extra: object = {}) =>
    prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: owner.id, number, title, ...extra } });
  const dark = await post(1, "Dark mode");
  const editor = await post(2, "Dark mode in the editor", { status: "PLANNED" });
  await post(3, "Dark mode for the docs", { status: "COMPLETED" });
  await post(4, "Dark mode for emails", { status: "CLOSED" });
  // More finished ones like it than are shown, closer to it than the open one: the open one still is.
  const vector = (x: number) => `[${[x, 1 - x, ...Array<number>(1534).fill(0)].join(",")}]`;
  const embed = (id: string, x: number) =>
    prisma.$executeRaw`INSERT INTO post_embedding ("postId", "projectId", model, "contentHash", embedding, "updatedAt") VALUES (${id}, ${project.id}, 'test', 'x', ${vector(x)}::vector, now())`;
  await embed(dark.id, 1);
  await embed(editor.id, 0.9);
  for (const n of [7, 8, 9, 10, 11]) {
    await embed((await post(n, `Dark mode ${n}`, { status: "COMPLETED" })).id, 1);
  }
  await post(5, "Dark mode please", { duplicateOfId: dark.id, status: "CLOSED" });
  const other = await createProject(await signUp("Oscar Other"));
  await prisma.post.create({ data: { projectId: other.id, boardId: other.boards[0]!.id, authorId: owner.id, number: 1, title: "Dark mode" } });

  expect(await postsLike(project.id, dark, SIGNED_OUT_VIEWER, { open: true })).toEqual([
    { id: expect.any(String), number: 2, title: "Dark mode in the editor", voteCount: 0, status: "PLANNED", sample: false, boardSlug: "editor", visibility: "PUBLIC", authorId: expect.any(String) },
  ]);
  // Nothing like it: nothing to show.
  expect(await postsLike(project.id, await post(6, "Exports"), SIGNED_OUT_VIEWER, { open: true })).toEqual([]);
});

test("a post's newer and older neighbours, newest first as Feedback lists them, past merged ones", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const board = project.boards[0]!;
  const ids: string[] = [];
  for (const number of [1, 2, 3, 4]) {
    ids.push((await prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: owner.id, number, title: `Idea ${number}` } })).id);
  }
  await prisma.post.update({ where: { id: ids[2]! }, data: { duplicateOfId: ids[0]!, status: "CLOSED" } });
  expect(await postNeighbours(project.id, 2)).toEqual({ newer: 4, older: 1 });
  expect(await postNeighbours(project.id, 4)).toEqual({ newer: null, older: 2 });
  expect(await postNeighbours(project.id, 1)).toEqual({ newer: 2, older: null });
});

test("a post found both ways ranks first even when it's sixth by meaning alone", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const board = project.boards[0]!;
  const post = (number: number, title: string) => prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: owner.id, number, title } });
  const vector = (x: number) => `[${[x, 1 - x, ...Array<number>(1534).fill(0)].join(",")}]`;
  const dark = await post(1, "Dark mode");
  // Five closer by meaning than the one whose words match too, none of them by its words.
  const closer = await Promise.all([0.99, 0.98, 0.97, 0.96, 0.95].map((x, i) => post(i + 2, `Night theme ${i + 1}`).then((p) => [p, x] as const)));
  const both = await post(7, "Dark mode in the editor");
  for (const [p, x] of [[dark, 1], ...closer, [both, 0.9]] as const) {
    await prisma.$executeRaw`INSERT INTO post_embedding ("postId", "projectId", model, "contentHash", embedding, "updatedAt") VALUES (${p.id}, ${project.id}, 'test', 'x', ${vector(x)}::vector, now())`;
  }
  expect((await postsLike(project.id, dark, TEAM_VIEWER))[0]!.title).toBe("Dark mode in the editor");
});

test("looks related beside a conversation: up to 3 open posts like its subject, the likest first; not linked, merged, completed or closed ones, sample ones, nor another project's", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const board = project.boards[0]!;
  const post = (number: number, title: string, extra: object = {}) =>
    prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: owner.id, number, title, ...extra } });
  // Those left out are the likest: each would be shown if it weren't.
  const exact = await post(1, "Export reports to CSV", { status: "COMPLETED" });
  await post(2, "Export reports to CSV", { status: "CLOSED" });
  await post(3, "Export reports to CSV", { duplicateOfId: exact.id, status: "CLOSED" });
  const linked = await post(4, "Export reports to CSV");
  await post(5, "Export reports as CSV", { status: "PLANNED" });
  await post(6, "Export reports");
  await post(7, "Reports to CSV");
  await post(8, "CSV reports");
  await post(9, "Dark mode");
  // A sample post (server/sample-content.ts) titled exactly like the conversation: never offered to a real one.
  await post(10, "Export reports to CSV", { sample: true });
  const other = await createProject(await signUp("Oscar Other"));
  await prisma.post.create({ data: { projectId: other.id, boardId: other.boards[0]!.id, authorId: owner.id, number: 1, title: "Export reports to CSV" } });
  const conversation = await prisma.conversation.create({ data: { projectId: project.id, number: 1, subject: "Export reports to CSV", origin: "API" } });
  await prisma.conversationPost.create({ data: { conversationId: conversation.id, postId: linked.id } });

  expect((await postsLikeConversation(project.id, conversation)).map((p) => p.number)).toEqual([7, 5, 6]);
  // Nothing like it: nothing to show.
  expect(await postsLikeConversation(project.id, { id: conversation.id, subject: "Billing question", sample: false })).toEqual([]);
});
