import { randomUUID } from "node:crypto";

import { type Doc, toPlainText } from "@tuti/content";
import { type Prisma, type TeamRole, prisma } from "@tuti/db";
import { onTestFinished, vi } from "vitest";
import { docOf, landEdit, lockProject } from "@tuti/jobs";

import { auth } from "@/server/auth/auth";
import type { Actor } from "@/server/operations/define";
import { appUrl } from "@/lib/hosts";
// The router, with every operation, loaded with the test file, not inside its first test's time (seconds, on a busy runner).
import "@/server/trpc/server";

import { request } from "./next-headers";

/** Helpers for database tests (*.db.test.ts). Each test file has its own database. */

export type TestUser = { id: string; email: string; cookie: string };

const PASSWORD = "correct horse battery staple";
/** PASSWORD's hash, made and checked once per file: both are slow on purpose, and many tests make a dozen people. */
let passwordHash: Promise<string> | undefined;

function hashedPassword(hasher: Awaited<typeof auth.$context>["password"]) {
  if (!passwordHash) {
    const { verify } = hasher;
    const hash = (passwordHash = hasher.hash(PASSWORD));
    const right = hash.then((made) => verify({ hash: made, password: PASSWORD }));
    // Signing in with it, as signUp does each time, answers what the first check said; any other password or hash is checked.
    hasher.verify = async (asked) => (asked.password === PASSWORD && asked.hash === (await hash) ? right : verify(asked));
  }
  return passwordHash;
}

/**
 * A new user (with a random e2e-…@example.com address unless given one), its address verified as its emailed link would,
 * signed in with its password through Better Auth (email-verification.db.test.ts signs up through it and opens the link).
 * `verified: false` leaves it unverified afterwards, as on a server without email.
 */
export async function signUp(name = "Test user", email = `e2e-${randomUUID()}@example.com`, { verified = true } = {}): Promise<TestUser> {
  const context = await auth.$context;
  const user = await context.internalAdapter.createUser({ email, name, emailVerified: true }, { method: "email-password" });
  await context.internalAdapter.linkAccount({ userId: user.id, providerId: "credential", accountId: user.id, password: await hashedPassword(context.password) });
  // On the app, as a browser would say: a session from no host or an unknown one works nowhere.
  const { headers } = await auth.api.signInEmail({ body: { email, password: PASSWORD }, headers: new Headers({ host: appUrl().host }), returnHeaders: true });
  if (!verified) {
    await prisma.user.update({ where: { id: user.id }, data: { emailVerified: false } });
  }
  const cookie = headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return { id: user.id, email, cookie };
}

/**
 * The request on `slug`'s portal's own address (its subdomain, as proxy.ts serves it) till the test ends: where a portal
 * page's shell (portal.shell) and its signing in find the portal, from the request's host, never an input.
 */
export function onPortalHost(slug: string) {
  request.host = `${slug}.localhost:3100`;
  onTestFinished(() => {
    request.host = "";
  });
}

/**
 * `user`'s sessions as if started on the project's portal ("Continue as"), and requests on its host for the rest of the
 * test. An unverified one's only on a server that sends no email, as the rest of the test then is.
 */
export async function onPortal(user: TestUser, project: { id: string; slug: string }) {
  await prisma.session.updateMany({ where: { userId: user.id }, data: { boundTo: project.id } });
  request.host = `${project.slug}.localhost:3100`;
  // An unverified password account is signed in only on a server that sends no email (server/session.ts).
  const { emailVerified } = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { emailVerified: true } });
  const smtp = process.env.SMTP_HOST;
  if (!emailVerified) {
    vi.stubEnv("SMTP_HOST", "");
  }
  onTestFinished(() => {
    request.host = "";
    vi.stubEnv("SMTP_HOST", smtp);
  });
}

/**
 * `run` on a server that sends no email (no SMTP_HOST), where an account is signed in without a verified address: on one
 * that sends email, the app has no session for it (server/session.ts).
 */
export async function withoutEmail<T>(run: () => Promise<T>): Promise<T> {
  const smtp = process.env.SMTP_HOST;
  vi.stubEnv("SMTP_HOST", "");
  try {
    return await run();
  } finally {
    vi.stubEnv("SMTP_HOST", smtp);
  }
}

/** Server actions called after this run as `user`; `null` means signed out. */
export function actAs(user: TestUser | null) {
  request.cookie = user?.cookie ?? "";
}

/** A tRPC caller as the request's own session (actAs, onPortal), as a page or the browser calls the router. */
export async function callerNow() {
  const [{ createCaller }, { sessionContext }, { getSession }] = await Promise.all([import("@/server/trpc/server"), import("@/server/trpc/context"), import("@/server/session")]);
  return createCaller(sessionContext(await getSession()));
}

/**
 * A call through the router as the app makes it (the request's own session, callerNow: actAs, onPortal): its answer, or
 * a refusal as `{ error }`, its message, as the app shows it.
 */
export async function asTheApp<T>(call: (caller: Awaited<ReturnType<typeof callerNow>>) => Promise<T>): Promise<T | { error: string }> {
  const { TRPCError } = await import("@trpc/server");
  try {
    return await call(await callerNow());
  } catch (error) {
    if (error instanceof TRPCError) {
      return { error: error.message };
    }
    throw error;
  }
}

/**
 * The uploads.* procedures (server/operations/uploads.ts) as the request's own session calls them (actAs, onPortal), with
 * a refusal as `{ error }`, its message: what the app shows. finish and status name `slug`'s project, as the app does.
 */
export async function uploadsAs(slug: () => string) {
  const [{ createCaller }, { sessionContext }, { getSession }, { TRPCError }] = await Promise.all([
    import("@/server/trpc/server"),
    import("@/server/trpc/context"),
    import("@/server/session"),
    import("@trpc/server"),
  ]);
  const caller = async () => createCaller(sessionContext(await getSession()));
  const said = async <T,>(call: () => Promise<T>): Promise<T | { error: string }> => {
    try {
      return await call();
    } catch (error) {
      if (error instanceof TRPCError) {
        return { error: error.message };
      }
      throw error;
    }
  };
  return {
    createUpload: (project: string, file: { type: string; size: number; name?: string }) => said(async () => (await caller()).uploads.create({ project, ...file })),
    finishUpload: (mediaId: string) => said(async () => (await caller()).uploads.finish({ project: slug(), mediaId })),
    uploadStatus: (mediaId: string) => said(async () => (await caller()).uploads.status({ project: slug(), mediaId })),
  };
}

/**
 * A tRPC caller (server/trpc), in process as pages, REST and MCP call the router: as a user by their cookie (on the app,
 * or the portal's host onPortal set), as nobody (null), as a project API key by its id (with its creator's current
 * role), or as an operation's actor (`call`'s context: a user by their id, in the session it names or else the one
 * they're signed in with now, a key as given, a visitor as nobody). Each call names its project, as the app's do: `caller.aiFirst.get({ project: slug })`.
 */
export async function callerAs(who: TestUser | null | { apiKeyId: string } | Actor) {
  const [{ createCaller }, { keyContext, sessionContext }, { sessionFrom }] = await Promise.all([import("@/server/trpc/server"), import("@/server/trpc/context"), import("@/server/session")]);
  const roleOf = async (projectId: string, userId: string) =>
    (await prisma.teamMember.findUnique({ where: { projectId_userId: { projectId, userId } }, select: { role: true } }))?.role;
  if (who && "kind" in who) {
    if (who.kind === "apiKey") {
      // Its creator's current role, as authenticate reads it: none (they left) refuses it, as the API does.
      return createCaller(keyContext({ ...who, role: (await roleOf(who.projectId, who.createdById)) ?? (null as unknown as TeamRole) }));
    }
    if (who.kind === "visitor") {
      return createCaller(sessionContext(null));
    }
    if (who.viaWidget) {
      throw new Error("callerAs: the widget's person signs in by their widget token (test/widget-messages.ts)");
    }
    // A session named (an operation acting on it: a device's registration): that one, as the mobile app reaches the
    // router with it (its token; the router hands its id to the operation only then). One with no row is a mistake.
    if (who.sessionId) {
      const named = await prisma.session.findFirst({ where: { id: who.sessionId, userId: who.userId }, select: { id: true, boundTo: true } });
      if (!named) {
        throw new Error(`callerAs: ${who.userId} has no session ${who.sessionId}`);
      }
      // A token works only for the app's sessions (api-auth.ts: authenticateSession): a portal's, or one bound nowhere, is
      // refused there before the router, so a test naming one is a mistake too.
      if (named.boundTo !== "app") {
        throw new Error(`callerAs: session ${named.id} isn't the app's (${named.boundTo ?? "bound nowhere"}), so its token is refused`);
      }
      return createCaller({ ...sessionContext(null), who: { kind: "session", userId: who.userId, sessionId: named.id, boundTo: "app", via: "token" } });
    }
    // Their session as they're signed in now (the app's, or a portal's: a reader's there), their latest; none: the app's.
    const session = await prisma.session.findFirst({ where: { userId: who.userId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, boundTo: true } });
    return createCaller({ ...sessionContext(null), who: { kind: "session", userId: who.userId, sessionId: session?.id ?? "test", boundTo: session?.boundTo ?? "app", via: "cookie" } });
  }
  if (who && "apiKeyId" in who) {
    const key = await prisma.apiKey.findUniqueOrThrow({ where: { id: who.apiKeyId }, select: { id: true, projectId: true, scope: true, createdById: true } });
    const role = await roleOf(key.projectId, key.createdById);
    if (!role) {
      throw new Error("This key's creator left the team: the key doesn't work (api-auth.ts: authenticate)");
    }
    const scope = key.scope === "WRITE" ? ("write" as const) : ("read" as const);
    return createCaller(keyContext({ kind: "apiKey", keyId: key.id, projectId: key.projectId, scope, createdById: key.createdById, role }));
  }
  const headers = new Headers({ host: request.host || appUrl().host, ...(who && { cookie: who.cookie }) });
  return createCaller(sessionContext(who && (await sessionFrom(headers, { refresh: false }))));
}

/** A project owned by `owner`, with one board ("feature-requests"). */
export async function createProject(owner: TestUser) {
  const slug = `p-${randomUUID().slice(0, 8)}`;
  return prisma.project.create({
    data: {
      slug,
      name: `Project ${slug}`,
      // On by default for a real project; off here unless a test turns it on (conversation-translation.db.test.ts), so a
      // test's customer messages ask the model fake only what the test scripts.
      translateConversations: false,
      team: { create: { userId: owner.id, role: "OWNER" } },
      boards: { create: { slug: "feature-requests", name: "Feature requests" } },
    },
    include: { boards: true, team: true },
  });
}

/** A new user on the project's team with `role`. */
export async function addMember(projectId: string, role: TeamRole) {
  const user = await signUp(`${role.toLowerCase()} user`);
  const member = await prisma.teamMember.create({ data: { projectId, userId: user.id, role } });
  return { ...user, memberId: member.id };
}

/** Where a server action redirected to (it throws Next.js's redirect error). */
export async function redirectTarget(action: Promise<unknown>): Promise<string> {
  const error: unknown = await action.then(
    () => undefined,
    (e: unknown) => e,
  );
  const digest = (error as { digest?: string } | undefined)?.digest ?? "";
  if (!digest.startsWith("NEXT_REDIRECT;")) {
    throw new Error("Expected the action to redirect", { cause: error });
  }
  return digest.split(";")[2]!;
}

/** A reader group's conditions for the people whose `groups` property (an SSO token's `groups`) has `name`. */
export const inGroupNamed = (name: string) => [{ property: "groups", op: "is" as const, value: name }];

/** What the check saves on an edit it passed that is a small correction in place (E5, E6): it may go out by itself. */
export const PASSED_CHECK = { pass: true, reasons: [], hints: [], verdict: "accept", scope: "correction" };

/**
 * A pull request's (number `number`) edit to an article, as the analysis saves it: `edit` maps the article's newest
 * text (its unpublished changes, or the published version) to the edit's, and it's saved into the unpublished changes
 * as a revision tagged with its update (landEdit), with the check's result (`check`: by default passed, a small
 * correction, so it may go out by itself; null for none, as an edit saved before the check). Returns the update.
 */
export async function landArticleEdit(
  projectId: string,
  articleId: string,
  number: number,
  edit: (doc: Doc) => Doc,
  { probability = 0.9, reason = `PR ${number}'s edit`, check = PASSED_CHECK as Prisma.InputJsonObject | null } = {},
) {
  const change = await prisma.codeChange.upsert({
    where: { projectId_repoId_number: { projectId, repoId: 1, number } },
    create: { projectId, repoId: 1, repo: "acme/app", number, url: `https://github.com/acme/app/pull/${number}`, title: `PR ${number}`, author: "octo", mergedAt: new Date(), state: "READY" },
    update: {},
  });
  const article = await prisma.article.findUniqueOrThrow({ where: { id: articleId }, select: { body: true, content: true, changes: { select: { body: true, content: true } } } });
  const writtenOn = docOf(article.changes ?? article);
  const doc = edit(writtenOn);
  // The overview covers the edits already waiting, as the analysis writes it.
  const waiting = await prisma.codeChangeAction.findMany({ where: { articleId, kind: "ARTICLE_EDIT", status: { in: ["PENDING", "SCHEDULED"] } }, select: { id: true } });
  const action = await prisma.codeChangeAction.create({
    data: {
      codeChangeId: change.id,
      kind: "ARTICLE_EDIT",
      articleId,
      probability,
      reason,
      payload: { problem: "wrong", title: "", before: toPlainText(writtenOn), body: toPlainText(doc), overview: `${reason}, with ${waiting.length} before it`, overviewOf: waiting.map((one) => one.id), ...(check && { check }) },
    },
  });
  const landed = await prisma.$transaction(async (tx) => {
    await lockProject(tx, projectId);
    return landEdit(tx, articleId, action.id, writtenOn, doc);
  });
  if (landed !== "landed") {
    throw new Error(`The edit didn't land: ${landed}`);
  }
  return action;
}

/** An article's text as sections: a heading and a paragraph each (`##`), or a paragraph alone. */
export function sectionsDoc(...parts: (string | [string, string])[]): Doc {
  return {
    type: "doc",
    content: parts.flatMap((part) =>
      typeof part === "string"
        ? [{ type: "paragraph", content: [{ type: "text", text: part }] }]
        : [
            { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: part[0] }] },
            { type: "paragraph", content: [{ type: "text", text: part[1] }] },
          ],
    ),
  };
}

/**
 * An article's next versions, one for each of `texts`, as the latest one's save left it: made at once, as fifty saves one
 * after another take seconds on a busy runner. Its versions so far go back an hour, so these come after them and before the next save's.
 */
export async function addVersions(articleId: string, texts: string[]) {
  await prisma.$executeRaw`UPDATE article_revision SET "createdAt" = "createdAt" - interval '1 hour' WHERE "articleId" = ${articleId}`;
  const latest = await prisma.articleRevision.findFirstOrThrow({
    where: { articleId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { title: true, collectionId: true, authorId: true, createdAt: true },
  });
  await prisma.articleRevision.createMany({
    data: texts.map((body, i) => ({ ...latest, articleId, body, content: sectionsDoc(body) as Prisma.InputJsonObject, createdAt: new Date(latest.createdAt.getTime() + (i + 1) * 1000) })),
  });
}

/**
 * Fails one of the next transactions with `error`, the ones before it (`skip`) going through: applying an Autopilot
 * update claims it in a transaction first, so `skip: 1` fails what comes after the claim (moving the post, its comment).
 */
export function failTransaction(error: Error, { skip = 0 } = {}) {
  const transaction = prisma.$transaction.bind(prisma) as (...args: unknown[]) => Promise<unknown>;
  let calls = 0;
  // Gone once it has failed one: later transactions (and another of these) see the real one.
  const spy = vi.spyOn(prisma, "$transaction").mockImplementation(((...args: unknown[]) => {
    if (calls++ < skip) {
      return transaction(...args);
    }
    spy.mockRestore();
    return Promise.reject(error);
  }) as never);
  return spy;
}

/**
 * Fails, with `error`, the first team lookup (server/session.ts onTeam) made once the post has a comment: something failing
 * right after a comment was saved. Returns whether it has failed yet.
 */
export function failTeamLookupAfterComment(postId: string, error = new Error("database blip")) {
  const findMember = prisma.teamMember.findUnique.bind(prisma.teamMember) as (...args: unknown[]) => Promise<unknown>;
  let failed = false;
  vi.spyOn(prisma.teamMember, "findUnique").mockImplementation((async (args: { where?: { projectId_userId?: unknown } }) => {
    if (!failed && args?.where?.projectId_userId !== undefined && (await prisma.comment.count({ where: { postId } })) > 0) {
      failed = true;
      throw error;
    }
    return findMember(args);
  }) as never);
  return () => failed;
}

/** Waits until `count` queries in this database (one by default) wait on a lock (another transaction holds what they need). */
export async function untilWaitingOnLock(count = 1) {
  for (let i = 0; i < 200; i++) {
    const [{ waiting }] = await prisma.$queryRaw<[{ waiting: number }]>`
      SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (waiting >= count) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Nothing waited on a lock");
}

/** What a save through the router answers, as the app's forms show it: nothing, or the refusal's message. */
async function asForm(save: () => Promise<unknown>): Promise<{ error?: string }> {
  return save().then(
    () => ({}),
    (error: Error) => ({ error: error.message }),
  );
}

/**
 * The posts like `title` (posts.similar), as the new post form asks for them through /api/trpc: as the widget's person
 * by their token (`Authorization: Widget <token>`), else the request's own cookies (actAs, onPortal).
 */
export async function findSimilarPosts(projectSlug: string, title: string, widgetToken?: string | null) {
  const [{ createCaller }, { requestContext }, { headers }] = await Promise.all([import("@/server/trpc/server"), import("@/server/trpc/context"), import("./next-headers")]);
  const said = await headers();
  // From the form's own page: the browser says so.
  said.set("sec-fetch-site", "same-origin");
  if (widgetToken) {
    said.set("authorization", `Widget ${widgetToken}`);
  }
  return (await createCaller(await requestContext(said)).posts.similar({ project: projectSlug, title })).posts;
}

/**
 * The portal's "Get updates by email" (changelogSubscribers.request), as its box asks through /api/trpc: as the request's
 * own cookies (actAs, onPortal), from a page in `pageLanguage` (its PAGE_LANGUAGE_HEADER) where that's given. The address
 * it was sent to, or the refusal's message.
 */
export async function subscribeToChangelog(projectSlug: string, email: string, pageLanguage?: string): Promise<{ sentTo?: string; error?: string }> {
  const [{ createCaller }, { requestContext }, { headers }, { PAGE_LANGUAGE_HEADER }] = await Promise.all([
    import("@/server/trpc/server"),
    import("@/server/trpc/context"),
    import("./next-headers"),
    import("@/lib/language-addresses"),
  ]);
  const said = await headers();
  // From the box's own page: the browser says so.
  said.set("sec-fetch-site", "same-origin");
  if (pageLanguage) {
    said.set(PAGE_LANGUAGE_HEADER, pageLanguage);
  }
  return createCaller(await requestContext(said))
    .changelogSubscribers.request({ project: projectSlug, email })
    .then(
      ({ sentTo }) => ({ sentTo }),
      (error: Error) => ({ error: error.message }),
    );
}

/** The request's cookie session's caller (actAs), as a page's client calls /api/trpc. */
async function cookieCallerNow() {
  const [{ createCaller }, { sessionContext }, { getSession }] = await Promise.all([import("@/server/trpc/server"), import("@/server/trpc/context"), import("@/server/session")]);
  return createCaller(sessionContext(await getSession()));
}

/** A form's text field, as the boards' forms send it ("" when it's missing). */
const formField = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};
type Visibility = "PUBLIC" | "PRIVATE" | "TEAM";
const visibilityOf = (form: FormData) => {
  const value = formField(form, "postVisibility");
  return value ? { postVisibility: value as Visibility } : {};
};

/** A post's number in its project, as the post's page has it. */
const numberOf = async (postId: string) => (await prisma.post.findUniqueOrThrow({ where: { id: postId }, select: { number: true } })).number;

/** A post's Merge, as its page sends it (posts.merge through the router, as whoever actAs() signed in): `from` into `into`. */
export async function mergePost(project: string, from: string, into: string): Promise<{ error?: string }> {
  const caller = await cookieCallerNow();
  const [number, target] = await Promise.all([numberOf(from), numberOf(into)]);
  return asForm(() => caller.posts.merge({ project, number, into: target }));
}

/** A post's Owner, as its page sends it (posts.update with the team member's email; null: nobody). */
export async function setPostOwner(project: string, postId: string, ownerId: string | null): Promise<{ error?: string }> {
  const caller = await cookieCallerNow();
  const owner = ownerId === null ? null : (await prisma.user.findUniqueOrThrow({ where: { id: ownerId }, select: { email: true } })).email;
  return asForm(async () => caller.posts.update({ project, number: await numberOf(postId), owner }));
}

/** A post's ETA, as its page sends it (posts.update; a month as 2026-12, null: none). */
export async function setPostEta(project: string, postId: string, eta: string | null): Promise<{ error?: string }> {
  const caller = await cookieCallerNow();
  return asForm(async () => caller.posts.update({ project, number: await numberOf(postId), eta }));
}

/** Settings → Boards & tags → New board as its form sends it (boards.create through the router, as whoever actAs() signed in). */
export async function createBoard(project: string, _prev: unknown, form: FormData): Promise<{ error?: string }> {
  const caller = await cookieCallerNow();
  return asForm(() => caller.boards.create({ project, name: formField(form, "name"), slug: formField(form, "slug"), description: formField(form, "description"), ...visibilityOf(form) }));
}

/** A board's Edit as its form sends it (boards.update through the router): every field, "" for the default words. */
export async function updateBoard(project: string, board: string, _prev: unknown, form: FormData): Promise<{ error?: string }> {
  const caller = await cookieCallerNow();
  return asForm(() =>
    caller.boards.update({
      project,
      board,
      name: formField(form, "name"),
      slug: formField(form, "slug"),
      description: formField(form, "description"),
      postButton: formField(form, "postButton"),
      titlePlaceholder: formField(form, "titlePlaceholder"),
      detailsPlaceholder: formField(form, "detailsPlaceholder"),
      ...visibilityOf(form),
    }),
  );
}

/** A board's Turn off or Turn on (boards.setOff through the router). */
export async function setBoardOff(project: string, board: string, off: boolean): Promise<{ error?: string }> {
  const caller = await cookieCallerNow();
  return asForm(() => caller.boards.setOff({ project, board, off }));
}

/** A board's Delete (boards.delete through the router). */
export async function deleteBoard(project: string, board: string): Promise<{ error?: string }> {
  const caller = await cookieCallerNow();
  return asForm(() => caller.boards.delete({ project, board }));
}

/** A collection's form, as the docs send it (collections.create or update through the router, as whoever actAs() signed in): the fields it has. */
export async function saveCollection(project: string, slug: string | null, _prev: unknown, form: FormData): Promise<{ error?: string }> {
  const [caller, { collectionInput }] = await Promise.all([cookieCallerNow(), import("@/lib/docs-forms")]);
  const sent = collectionInput(slug, form);
  return asForm(() => (sent.kind === "create" ? caller.collections.create({ project, ...sent.input }) : caller.collections.update({ project, ...sent.input })));
}

/** A tab's form, as the docs send it (tabs.create or update through the router): the fields it has. */
export async function saveTab(project: string, slug: string | null, _prev: unknown, form: FormData): Promise<{ error?: string }> {
  const [caller, { tabInput }] = await Promise.all([cookieCallerNow(), import("@/lib/docs-forms")]);
  const sent = tabInput(slug, form);
  return asForm(() =>
    sent.kind === "create"
      ? caller.tabs.create({ project, ...sent.input })
      : caller.tabs.update({ project, ...sent.input, landing: sent.input.landing as "first" | "overview" | "page" | undefined }),
  );
}

/**
 * A post's comment as the post page's form sends it (comments.create through the router, as whoever actAs() signed in):
 * its `postId`, `body`, `content`, `replyTo`, `internal` and `emailVoters` fields, as the form has them.
 */
export async function addComment(_prev: object, form: FormData): Promise<{ error?: string }> {
  const value = (name: string) => {
    const field = form.get(name);
    return typeof field === "string" ? field : undefined;
  };
  const post = await prisma.post.findUnique({ where: { id: value("postId") ?? "" }, select: { number: true, project: { select: { slug: true } } } });
  if (!post) {
    return { error: "Post not found" };
  }
  const caller = await cookieCallerNow();
  return asForm(() =>
    caller.comments.create({
      project: post.project.slug,
      number: post.number,
      content: value("content") || undefined,
      body: value("body"),
      ...(value("internal") === "on" && { internal: true }),
      ...(value("emailVoters") === "on" && { emailVoters: true }),
      replyTo: value("replyTo") || undefined,
    }),
  );
}

/**
 * The article editor's Save (saveArticleForm, as useArticleEditorSaves runs it in the browser) through the signed-in
 * user's caller: what the form shows next. A new draft (`slug` null) or changes to article `slug`.
 */
export async function saveFromEditor(project: string, slug: string | null, formData: FormData) {
  const [caller, { saveArticleForm }] = await Promise.all([callerNow(), import("@/components/article-editor-saves")]);
  const { state, at } = await saveArticleForm(
    {
      create: (input) => caller.articles.create({ project, ...input }),
      update: (input) => caller.articles.update({ project, ...input }),
      version: (input) => caller.articles.version({ project, ...input }),
      // The router's refusal (a TRPCError): the operation's code is on its cause.
      refusal: (error) => ({ code: (error as { cause?: { code?: string } }).cause?.code ?? "", message: (error as Error).message }),
    },
    slug,
    formData,
  );
  return { ...state, at };
}

/** The article editor's Settings panel (articleSettingsInput) through the signed-in user's caller: nothing, why it was refused, or its new address's slug (`at`). */
export async function saveSettingsFromEditor(project: string, slug: string, formData: FormData): Promise<{ error?: string; at?: string }> {
  const [caller, { articleSettingsInput }] = await Promise.all([callerNow(), import("@/lib/docs-forms")]);
  try {
    const { slug: at } = await caller.articles.update({ project, ...articleSettingsInput(slug, formData) });
    return at === slug ? {} : { at };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/** An article's version editor's Save (articleVersionInput, as ArticleVersionEditor sends it) through the signed-in user's caller: nothing, or why it was refused. */
export async function saveFromVersionEditor(project: string, slug: string, language: string, formData: FormData): Promise<{ error?: string }> {
  const [caller, { articleVersionInput }] = await Promise.all([callerNow(), import("@/lib/docs-forms")]);
  try {
    await caller.articles.saveVersion({ project, slug, language: language as "de", ...articleVersionInput(formData) });
    return {};
  } catch (error) {
    return { error: (error as Error).message };
  }
}
