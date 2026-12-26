import { prisma } from "@tuti/db";
import { failLostExports, handlers } from "@tuti/jobs";
import { mediaStorage } from "@tuti/shared/storage";
import { billingFile, type S3Fake, startS3Fake } from "@tuti/testkit";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

import { GET as openLink } from "@/app/app/(workspace)/[project]/exports/[id]/route";
import { call } from "@/test/call";
import { actAs, createProject, signUp, type TestUser } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";

import { deleteProject } from "./operations/more";
import { downloadExport, exportsSettled, getExport, startExport } from "./operations/exports";

// The real queue, but one that can refuse the next job (as Hatchet unreachable would).
const queue = vi.hoisted(() => ({ refuseNext: false }));
vi.mock("@tuti/jobs", async (importOriginal) => {
  const real = await importOriginal<typeof import("@tuti/jobs")>();
  return {
    ...real,
    enqueue: (async (...args) => {
      if (queue.refuseNext) {
        queue.refuseNext = false;
        throw new Error("Hatchet is unreachable");
      }
      return real.enqueue(...args);
    }) as typeof real.enqueue,
  };
});

// A Hatchet that refuses every job (as one unreachable would), for a test on the Hatchet path: offline whatever is set up.
vi.mock("@tuti/shared/hatchet", () => ({
  getHatchet: () => ({
    runNoWait: async () => {
      throw new Error("Hatchet isn't answering");
    },
  }),
}));

let s3: S3Fake;
const quiet = { info: () => {}, warn: () => {} };

beforeAll(async () => {
  s3 = await startS3Fake();
  for (const [name, value] of Object.entries(s3.env)) {
    vi.stubEnv(name, value);
  }
  vi.stubEnv("APP_URL", "https://app.tuti.example");
});
afterAll(() => s3.close());

const as = (user: TestUser, projectId: string) => ({ actor: { kind: "user" as const, userId: user.id }, projectId });

async function teamProject() {
  const owner = await signUp("Olive Owner");
  const admin = await signUp("Ada Admin");
  const project = await createProject(owner);
  await prisma.teamMember.create({ data: { projectId: project.id, userId: admin.id, role: "ADMIN" } });
  return { owner, admin, project };
}

/** Starts an export and waits for its build (inline here, not waited for by the request). */
async function exported(user: TestUser, projectId: string) {
  const started = await call(startExport, as(user, projectId), {});
  await exportsSettled();
  return started;
}

/** The export's stored file's key. */
const keyOf = async (id: string) => (await prisma.projectExport.findUniqueOrThrow({ where: { id }, select: { key: true } })).key!;

/** This export's files in storage. */
const filesOf = (projectId: string, id: string) => [...s3.objects.keys()].filter((key) => key.startsWith(`attachments/${projectId}/exports/${id}`));

/** The stored zip's files, by name. */
function unzipped(key: string): Record<string, string> {
  const files = unzipSync(new Uint8Array(s3.objects.get(key)!.body));
  return Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, strFromU8(bytes)]));
}

test("an export is built in the background, emailed to who asked as a link to the app, with the project's content and none of its secrets", async () => {
  const { owner, admin, project } = await teamProject();
  const projectId = project.id;
  // Secrets the zip must leave out: the single sign-on secret, a webhook's secret, people's and subscribers' unsubscribe tokens.
  await prisma.project.update({ where: { id: projectId }, data: { ssoSecret: "sso-secret-must-stay", docsTitle: "Acme help" } });
  await prisma.webhook.create({ data: { projectId, url: "https://hooks.example.com/tuti", secret: "whsec-must-stay", events: ["post.created"], createdById: owner.id } });
  const reader = await signUp("Rita Reader");
  const subscriber = await prisma.changelogSubscriber.create({ data: { projectId, email: "e2e-subscriber@example.com", confirmedAt: new Date() } });
  await prisma.ssoIdentity.create({ data: { projectId, externalId: "app-user-7", userId: reader.id, email: "e2e-rita@example.com", properties: { plan: "pro" } } });
  await prisma.company.create({ data: { projectId, externalId: "co-1", name: "Rita's company" } });

  await prisma.article.create({ data: { projectId, slug: "getting-started", title: "Getting started", body: "Install the app first.", publishedAt: new Date() } });
  await prisma.changelogEntry.create({ data: { projectId, number: 1, title: "Dark mode", body: "Dark mode is here.", publishedAt: new Date() } });
  const post = await prisma.post.create({ data: { projectId, boardId: project.boards[0]!.id, authorId: reader.id, number: 1, title: "Export to CSV", body: "Please, with \"quotes\", commas" } });
  await prisma.comment.create({ data: { projectId, postId: post.id, authorId: owner.id, body: "On our list" } });
  // A title a spreadsheet would run as a formula, behind a space it may drop.
  await prisma.post.create({ data: { projectId, boardId: project.boards[0]!.id, authorId: reader.id, number: 2, title: ' =HYPERLINK("https://evil.example")', body: "" } });
  await prisma.vote.create({ data: { projectId, postId: post.id, userId: reader.id } });
  const conversation = await prisma.conversation.create({ data: { projectId, number: 1, subject: "Billing question", origin: "EMAIL", email: "e2e-asker@example.com", userId: reader.id } });
  await prisma.conversationMessage.create({ data: { projectId, conversationId: conversation.id, author: "USER", channel: "EMAIL", body: "How do I pay yearly?" } });

  // Built after it answers, inline (JOBS_DRIVER=inline) too: it answers while the upload is held.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  s3.beforePut = () => held;
  const started = await call(startExport, as(admin, projectId), {}).finally(() => {
    release();
    s3.beforePut = undefined;
  });
  expect(started).toMatchObject({ state: "running", requestedBy: "Ada Admin", downloadedAt: null });
  await exportsSettled();
  expect((await call(getExport, as(owner, projectId), {})).export).toMatchObject({ id: started.id, state: "ready" });

  const email = await mailbox.latestTo(admin.email);
  expect(email.subject).toBe(`Your export of ${project.name} is ready`);
  expect(email.html).toContain(`https://app.tuti.example/app/${project.slug}/exports/${started.id}`);
  // Made a member since asking (who couldn't download it): no email, sent again or late.
  const sent = mailbox.emails.length;
  await prisma.teamMember.update({ where: { projectId_userId: { projectId, userId: admin.id } }, data: { role: "MEMBER" } });
  await handlers.exportEmailed({ exportId: started.id }, quiet);
  expect(mailbox.emails.length).toBe(sent);
  await prisma.teamMember.update({ where: { projectId_userId: { projectId, userId: admin.id } }, data: { role: "ADMIN" } });

  const files = unzipped(await keyOf(started.id));
  expect(Object.keys(files).sort()).toEqual([
    "README.md",
    "changelog/1-dark-mode.md",
    "changelog/subscribers.csv",
    "companies.csv",
    "conversations.json",
    "feedback/boards.csv",
    "feedback/comments.csv",
    "feedback/posts.csv",
    "feedback/tags.csv",
    "feedback/votes.csv",
    "help-center/collections.csv",
    "help-center/getting-started.md",
    "help-center/tabs.csv",
    "settings.json",
    "users.csv",
  ]);
  expect(files["help-center/getting-started.md"]).toMatch(/^---\ntitle: "Getting started"\nstatus: "published"[\s\S]*---\n\nInstall the app first\.\n$/);
  expect(files["changelog/1-dark-mode.md"]).toContain("Dark mode is here.");
  expect(files["feedback/posts.csv"]).toContain('1,Export to CSV,feature-requests,open');
  expect(files["feedback/posts.csv"]).toContain('"Please, with ""quotes"", commas"');
  expect(files["feedback/posts.csv"]).toContain(`"' =HYPERLINK(""https://evil.example"")"`);
  expect(files["feedback/votes.csv"]).toContain("1,Rita Reader,e2e-rita@example.com");
  expect(files["users.csv"]).toContain('app-user-7,Rita Reader,e2e-rita@example.com,"{""plan"":""pro""}"');
  expect(JSON.parse(files["conversations.json"]!)).toMatchObject([{ number: 1, subject: "Billing question", messages: [{ author: "user", body: "How do I pay yearly?" }] }]);
  const settings = JSON.parse(files["settings.json"]!);
  expect(settings).toMatchObject({ project: { name: project.name, docsTitle: "Acme help" }, webhooks: [{ url: "https://hooks.example.com/tuti" }] });

  const everything = Object.values(files).join("\n");
  const tokens = await prisma.user.findMany({ where: { id: { in: [owner.id, admin.id, reader.id] } }, select: { unsubscribeToken: true } });
  for (const secret of ["sso-secret-must-stay", "whsec-must-stay", subscriber.token, ...tokens.map((user) => user.unsubscribeToken)]) {
    expect(everything).not.toContain(secret);
  }
  expect(Object.keys(settings.project)).not.toContain("ssoSecret");
});

test("every vote is in the zip once, however many one person cast or one post has (past a batch of rows)", async () => {
  const { owner, project } = await teamProject();
  const voter = await signUp("Val Voter");
  const numbers = Array.from({ length: 201 }, (_, i) => i + 1);
  await prisma.post.createMany({ data: numbers.map((number) => ({ projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number, title: `Post ${number}`, body: "" })) });
  const posts = await prisma.post.findMany({ where: { projectId: project.id }, select: { id: true, number: true }, orderBy: { id: "asc" } });
  await prisma.vote.createMany({ data: posts.map((post) => ({ projectId: project.id, postId: post.id, userId: voter.id })) });
  // The first post read has more voters than a batch, so one ends among them.
  const first = posts[0]!;
  const others = numbers.map((n) => ({ id: `${project.id}-${n}`, name: `Voter ${n}`, email: `e2e-${project.id}-${n}@example.com` }));
  await prisma.user.createMany({ data: others });
  await prisma.vote.createMany({ data: others.map((user) => ({ projectId: project.id, postId: first.id, userId: user.id })) });
  const { id } = await exported(owner, project.id);
  const rows = unzipped(await keyOf(id))["feedback/votes.csv"]!.trim().split("\r\n").slice(1);
  const votes = [...numbers.map((number) => `${number},${voter.email}`), ...others.map((user) => `${first.number},${user.email}`)];
  expect(rows.map((row) => row.split(",")).map(([number, , email]) => `${number},${email}`).sort()).toEqual(votes.sort());
});

test("asking again while an export runs gives that export; one stuck past its hours reads as failed and a new one starts; a build storage refuses ends failed, nothing stored", async () => {
  const { owner, project } = await teamProject();
  const running = await prisma.projectExport.create({ data: { projectId: project.id, requestedById: owner.id } });
  expect(await call(startExport, as(owner, project.id), {})).toMatchObject({ id: running.id, state: "running" });
  // Hatchet may still be trying it 9 hours on (three tries of 2 hours' wait and an hour's run): running still.
  await prisma.projectExport.update({ where: { id: running.id }, data: { createdAt: new Date(Date.now() - 10 * 60 * 60 * 1000) } });
  expect((await call(getExport, as(owner, project.id), {})).export).toMatchObject({ id: running.id, state: "running" });
  await prisma.projectExport.update({ where: { id: running.id }, data: { createdAt: new Date(Date.now() - 13 * 60 * 60 * 1000) } });
  expect((await call(getExport, as(owner, project.id), {})).export).toMatchObject({ id: running.id, state: "failed" });

  // Storage refusing the upload (a bucket that isn't there): the new export fails, saying so, with nothing stored.
  vi.stubEnv("MEDIA_S3_BUCKET", "no-such-bucket");
  try {
    const failed = await exported(owner, project.id);
    expect((await call(getExport, as(owner, project.id), {})).export).toMatchObject({ id: failed.id, state: "failed", error: "The export couldn't be built. Try again." });
    expect(failed.id).not.toBe(running.id);
    expect([...s3.objects.keys()].filter((key) => key.includes(project.id))).toEqual([]);
  } finally {
    vi.stubEnv("MEDIA_S3_BUCKET", s3.env.MEDIA_S3_BUCKET);
  }
  // The stuck one is failed for good: a try of it running late builds nothing, keeps nothing and emails no one.
  expect(await prisma.projectExport.findUniqueOrThrow({ where: { id: running.id }, select: { state: true } })).toEqual({ state: "FAILED" });
  expect(await handlers.buildExport({ exportId: running.id }, quiet)).toEqual({ skipped: "not running" });

  // A zip past 2 GB: its size as it is.
  await prisma.projectExport.create({ data: { projectId: project.id, requestedById: owner.id, state: "READY", size: 3_000_000_000, readyAt: new Date(), expiresAt: new Date(Date.now() + 60_000) } });
  expect((await call(getExport, as(owner, project.id), {})).export).toMatchObject({ state: "ready", size: 3_000_000_000 });
});

/** Opens an export's emailed link as the browser would, as `who` (actAs): where it lands, or "404". */
async function open(who: TestUser | null, slug: string, id: string): Promise<string> {
  actAs(who);
  return openLink(new Request(`https://app.tuti.example/app/${slug}/exports/${id}`), { params: Promise.resolve({ project: slug, id }) }).then(
    () => "no redirect",
    (error: { digest?: string }) =>
      error.digest?.match(/^NEXT_REDIRECT;\w+;([^;]+);/)?.[1] ?? (error.digest?.startsWith("NEXT_HTTP_ERROR_FALLBACK;404") ? "404" : Promise.reject(error)),
  );
}

test("the emailed link downloads for an owner or admin while its 7 days last, recorded as downloaded; signed out, sign in first; a member gets nothing; expired, Import & export, and its file is deleted", async () => {
  const { owner, admin, project } = await teamProject();
  const member = await signUp("Mo Member");
  await prisma.teamMember.create({ data: { projectId: project.id, userId: member.id, role: "MEMBER" } });
  const { id } = await exported(owner, project.id);
  const key = await keyOf(id);

  for (const who of [owner, admin]) {
    const url = new URL(await open(who, project.slug, id));
    expect(url.pathname).toContain(`/exports/${id}-`);
    expect(url.searchParams.get("response-content-disposition")).toContain(`${project.slug}-export-`);
  }
  expect((await call(getExport, as(owner, project.id), {})).export?.downloadedAt).not.toBeNull();
  expect(await open(null, project.slug, id)).toBe(`/app/auth/sign-in?next=${encodeURIComponent(`/app/${project.slug}/exports/${id}`)}`);
  // Below an admin: nothing, as the project's settings answer them.
  expect(await open(member, project.slug, id)).toBe("404");

  await prisma.projectExport.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  await expect(call(downloadExport, as(owner, project.id), { id })).rejects.toMatchObject({ status: 409, message: "This export has expired. Export again." });
  expect(await open(owner, project.slug, id)).toBe(`/app/${project.slug}/settings/import-export`);
  expect((await call(getExport, as(owner, project.id), {})).export?.state).toBe("expired");
  expect(s3.objects.has(key)).toBe(true);
  // A try cut short between storing and marking it ready left its own file: deleted with it.
  await mediaStorage()!.put(`attachments/${project.id}/exports/${id}-cut-short.zip`, new Uint8Array([1]), "application/zip");
  await handlers.expireExports({}, quiet);
  expect(filesOf(project.id, id)).toEqual([]);
});

test("a try of the build overlapping one that finished first leaves that one's zip and deletes its own", async () => {
  const { owner, project } = await teamProject();
  const running = await prisma.projectExport.create({ data: { projectId: project.id, requestedById: owner.id } });
  // The other try marks it ready, with its own file, while this one uploads.
  const theirs = `attachments/${project.id}/exports/${running.id}-other.zip`;
  s3.beforePut = async (put) => {
    if (put.includes(`/exports/${running.id}-`)) {
      await prisma.projectExport.update({ where: { id: running.id }, data: { state: "READY", key: theirs, readyAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000) } });
    }
  };
  try {
    expect(await handlers.buildExport({ exportId: running.id }, quiet)).toEqual({ cancelled: true });
  } finally {
    s3.beforePut = undefined;
  }
  expect(await keyOf(running.id)).toBe(theirs);
  // Theirs was never written here (the fake holds only this try's): none left.
  expect(filesOf(project.id, running.id)).toEqual([]);
});

test("a build whose export stops running while it uploads (failed as stuck) deletes its zip and emails no one", async () => {
  const { owner, project } = await teamProject();
  const running = await prisma.projectExport.create({ data: { projectId: project.id, requestedById: owner.id } });
  const sent = mailbox.emails.length;
  s3.beforePut = async (put) => {
    if (put.includes(`/exports/${running.id}-`)) {
      await prisma.projectExport.update({ where: { id: running.id }, data: { state: "FAILED", error: "The export stopped. Try again." } });
    }
  };
  try {
    expect(await handlers.buildExport({ exportId: running.id }, quiet)).toEqual({ cancelled: true });
  } finally {
    s3.beforePut = undefined;
  }
  expect(filesOf(project.id, running.id)).toEqual([]);
  expect(mailbox.emails.length).toBe(sent);
});

test("deleting a project cancels its export still running, and the sweep leaves no export file", async () => {
  const { owner, project } = await teamProject();
  const ready = await exported(owner, project.id);
  const running = await prisma.projectExport.create({ data: { projectId: project.id, requestedById: owner.id } });
  expect(s3.objects.has(await keyOf(ready.id))).toBe(true);

  await call(deleteProject, as(owner, project.id), { name: project.name });
  // The running export's job, reaching the worker after the delete: nothing built or stored.
  expect(await handlers.buildExport({ exportId: running.id }, quiet)).toEqual({ skipped: "not running" });
  await handlers.sweepDeletedProjects({}, quiet);
  expect([...s3.objects.keys()].filter((key) => key.includes(project.id))).toEqual([]);
});

test("with plans, the export holds the conversations the inbox shows on the plan, not those past its history", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  const { owner, project } = await teamProject();
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
  const conversation = (number: number, status: "OPEN" | "CLOSED", days: number) =>
    prisma.conversation.create({ data: { projectId: project.id, number, subject: `Subject ${number}`, origin: "EMAIL", email: "e2e-asker@example.com", status, activeAt: daysAgo(days), updatedAt: daysAgo(days) } });
  // Free: 7 days.
  await conversation(1, "CLOSED", 3);
  await conversation(2, "CLOSED", 40);
  await conversation(3, "OPEN", 100);

  const started = await exported(owner, project.id);
  const conversations: { number: number }[] = JSON.parse(unzipped(await keyOf(started.id))["conversations.json"]!);
  expect(conversations.map((c) => c.number)).toEqual([1, 3]);
});

test("an export whose job the queue refuses reads as failed, and asking again starts a new one", async () => {
  const { owner, project } = await teamProject();
  vi.stubEnv("JOBS_DRIVER", "hatchet");
  queue.refuseNext = true;
  try {
    await expect(call(startExport, as(owner, project.id), {})).rejects.toThrow("Hatchet is unreachable");
  } finally {
    vi.stubEnv("JOBS_DRIVER", "inline");
  }
  const failed = (await call(getExport, as(owner, project.id), {})).export!;
  expect(failed).toMatchObject({ state: "failed", error: "The export couldn't start. Try again." });
  const again = await exported(owner, project.id);
  expect(again.id).not.toBe(failed.id);
});

test("a build that can't make its working folder ends failed, not running", async () => {
  const { owner, project } = await teamProject();
  const running = await prisma.projectExport.create({ data: { projectId: project.id, requestedById: owner.id } });
  const tmp = process.env.TMPDIR ?? "";
  vi.stubEnv("TMPDIR", "/no-such-folder");
  try {
    expect(await handlers.buildExport({ exportId: running.id }, quiet)).toEqual({ failed: true });
  } finally {
    vi.stubEnv("TMPDIR", tmp);
  }
  expect(await prisma.projectExport.findUniqueOrThrow({ where: { id: running.id }, select: { state: true } })).toEqual({ state: "FAILED" });
});

test("a ready export whose email the queue refuses is emailed from the build", async () => {
  const { owner, project } = await teamProject();
  const running = await prisma.projectExport.create({ data: { projectId: project.id, requestedById: owner.id } });
  const sent = mailbox.emails.length;
  // Hatchet refusing it (the fake above): the email job can't be queued.
  vi.stubEnv("JOBS_DRIVER", "hatchet");
  try {
    expect(await handlers.buildExport({ exportId: running.id }, quiet)).toMatchObject({ size: expect.any(Number) });
  } finally {
    vi.stubEnv("JOBS_DRIVER", "inline");
  }
  expect(mailbox.emails.length).toBe(sent + 1);
  expect((await mailbox.latestTo(owner.email)).subject).toBe(`Your export of ${project.name} is ready`);
});

test("with jobs inline, an export running when the server stopped is failed as it starts, and Export starts a new one", async () => {
  const { owner, project } = await teamProject();
  const lost = await prisma.projectExport.create({ data: { projectId: project.id, requestedById: owner.id } });
  expect(await failLostExports()).toBeGreaterThanOrEqual(1);
  expect((await call(getExport, as(owner, project.id), {})).export).toMatchObject({ id: lost.id, state: "failed", error: "The export stopped. Try again." });
  expect((await exported(owner, project.id)).id).not.toBe(lost.id);
});

test("a project with more files than one zip holds without ZIP64 (65,534) ends failed, saying so, with nothing stored", async () => {
  const { owner, project } = await teamProject();
  // 13 files besides articles and changelog entries: one article more than fits.
  const articles = 65_534 - 13 + 1 - (await prisma.article.count({ where: { projectId: project.id } })) - (await prisma.changelogEntry.count({ where: { projectId: project.id } }));
  // Their own public ids: 65,000 random ones (8 characters) would collide about once in a thousand runs.
  await prisma.$executeRaw`
    INSERT INTO article (id, "projectId", "publicId", slug, title, "updatedAt")
    SELECT 'many-' || n, ${project.id}, 'a_' || lpad(n::text, 8, '0'), 'article-' || n, 'Article', now()
    FROM generate_series(1, ${articles}::int) AS n`;
  const { id } = await exported(owner, project.id);
  expect((await call(getExport, as(owner, project.id), {})).export).toMatchObject({ id, state: "failed", error: "This project is too big to export as one file: over 65,534 files or 4 GB." });
  expect(filesOf(project.id, id)).toEqual([]);
}, 120_000);

test("the sweep deletes an export that never got ready, with the files its tries left, once its 7 days are over, not while a try may still be writing", async () => {
  const { owner, project } = await teamProject();
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
  const unready = async (state: "FAILED" | "RUNNING", days: number) => {
    const row = await prisma.projectExport.create({ data: { projectId: project.id, requestedById: owner.id, state, createdAt: daysAgo(days) } });
    // A try cut short between storing its file and marking the export ready.
    await mediaStorage()!.put(`attachments/${project.id}/exports/${row.id}-cut-short.zip`, new Uint8Array([1]), "application/zip");
    return row.id;
  };
  const failed = await unready("FAILED", 10);
  // Stuck running (reads as failed) and never failed for good: no export asked for since.
  const stuck = await unready("RUNNING", 10);
  const recent = await unready("FAILED", 1);
  await handlers.expireExports({}, quiet);
  expect(filesOf(project.id, failed)).toEqual([]);
  expect(filesOf(project.id, stuck)).toEqual([]);
  expect(filesOf(project.id, recent)).toEqual([`attachments/${project.id}/exports/${recent}-cut-short.zip`]);
  const left = await prisma.projectExport.findMany({ where: { projectId: project.id }, select: { id: true } });
  expect(left.map((row) => row.id)).toEqual([recent]);
});
