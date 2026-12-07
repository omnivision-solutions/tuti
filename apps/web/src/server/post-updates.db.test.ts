import { type CodeChangeActionKind, prisma } from "@tuti/db";
import { COMMENT_OUTDATED, COMMENT_UNSURE, handlers, POST_COMMENT_MAX, postVersion, queueAutopilotNotices, readAutopilotButton, scheduleByItself, sendAutopilotEmails, signAutopilotButton } from "@tuti/jobs";
import { startModelFake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { GET as act } from "@/app/app/(workspace)/[project]/code-changes/[id]/act/route";
import { POST_COMMENT_LIMIT, postWaits } from "@/lib/autopilot-words";
import {
  applyCodeChangeAction,
  dismissCodeChangeAction,
  getCodeChangeTarget,
  listCodeChangeTargets,
  undoCodeChangeAction,
} from "@/server/operations/code-changes";
import { createComment, createPost, MAX_TEXT_LENGTH } from "@/server/operations/create";
import { runOperation } from "@/server/operations/define";
import { updatePost } from "@/server/operations/manage";
import { call } from "@/test/call";
import { actAs, asTheApp, addMember, createProject, signUp, type TestUser } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";

/** A post's update from several pull requests (docs/plan.md, V4): one status change with one comment, each pull request's part kept. */

let owner: TestUser;
let voter: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
let post: { id: string; number: number };
let number = 0;

// AI on (Autopilot and its email need it), with local fakes: nothing leaves the machine.
let fakes: { close: () => Promise<void> }[] = [];
beforeAll(async () => {
  const model = await startModelFake();
  const openai = model.embeddings;
  fakes = [model, openai];
  for (const [name, value] of Object.entries({ ...model.env })) {
    vi.stubEnv(name, value);
  }
});
afterAll(() => Promise.all(fakes.map((fake) => fake.close())));
afterEach(() => vi.restoreAllMocks());

beforeEach(async () => {
  await prisma.autopilotNotice.deleteMany({});
  owner = await signUp("Olive Owner");
  voter = await signUp("Vera Voter");
  await prisma.user.update({ where: { id: voter.id }, data: { emailVerified: true } });
  project = await createProject(owner);
  actAs(owner);
  const created = await call(createPost, { actor: { kind: "user", userId: voter.id }, projectId: project.id }, { board: "feature-requests", title: "Recurring events" });
  post = await prisma.post.update({ where: { projectId_number: { projectId: project.id, number: created.number } }, data: { status: "PLANNED" }, select: { id: true, number: true } });
});

const team = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });

/** A merged pull request's part of the post's update. */
async function part(kind: CodeChangeActionKind, comment?: string, extra = {}) {
  number++;
  const change = await prisma.codeChange.create({
    data: { projectId: project.id, repoId: 1, repo: "acme/app", number, url: `https://github.com/acme/app/pull/${number}`, title: `PR ${number}`, author: "octo", mergedAt: new Date(), state: "READY", summary: `What ${number} changed` },
  });
  const action = await prisma.codeChangeAction.create({
    data: { codeChangeId: change.id, kind, postId: post.id, probability: 0.9, reason: `Because of ${number}`, payload: comment === undefined ? {} : { comment }, ...extra },
  });
  return { ...action, url: change.url };
}

const review = () => call(getCodeChangeTarget, team(), { type: "feedback", id: post.id });
const postNow = async () => {
  const now = await prisma.post.findUniqueOrThrow({
    where: { id: post.id },
    select: { status: true, commentCount: true, comments: { select: { body: true } }, links: { select: { url: true } } },
  });
  return { ...now, links: now.links.map((link) => link.url).sort() };
};
/** The statuses of these updates, in the order given. */
const statuses = (...ids: string[]) =>
  prisma.codeChangeAction.findMany({ where: { id: { in: ids } }, select: { id: true, status: true } }).then((rows) => ids.map((id) => rows.find((row) => row.id === id)!.status));

test("a second pull request's progress update joins the waiting one: one update with one comment, approved once, linked to both", async () => {
  const first = await part("MOVES_FORWARD", "Weekly repeats are out.");
  const second = await part("MOVES_FORWARD", "Monthly ones are out too.");
  expect((await review()).update).toEqual({
    parts: [first.id, second.id],
    revision: postVersion([first.id, second.id]),
    kind: "moves_forward",
    comment: "Weekly repeats are out.\n\nMonthly ones are out too.",
    status: "pending",
    applyLikely: true,
    // Approving moves the Planned post on to In progress, which emails its author, Vera (not on the team): one person.
    emails: 1,
    waitReason: null,
  });
  // The list shows the post once, as its one update.
  const { feedback } = await call(listCodeChangeTargets, team(), {});
  expect(feedback).toEqual([expect.objectContaining({ path: `feedback/${post.id}`, badge: "in_progress", waiting: 2, likely: [expect.objectContaining({ kind: "moves_forward", revision: postVersion([first.id, second.id]) })] })]);

  // Approving either part approves all of it: one comment, its people told once.
  await call(applyCodeChangeAction, team(), { id: second.id, revision: postVersion([first.id, second.id]) });
  expect(await postNow()).toEqual({
    status: "IN_PROGRESS",
    commentCount: 1,
    // (A paragraph each.)
    comments: [{ body: "Weekly repeats are out.\nMonthly ones are out too." }],
    links: [first.url, second.url].sort(),
  });
  expect(await statuses(first.id, second.id)).toEqual(["APPLIED", "APPLIED"]);
  expect((await review()).update).toBeNull();
  await expect(call(applyCodeChangeAction, team(), { id: first.id })).rejects.toThrow("Someone already applied or dismissed this");
});

// The comment goes through comments.create's own check (runOperation): one its approver couldn't post directly (here,
// another project's single sign-on user on this team) is refused, and the update is left unapplied and waiting again.
test("a comment its approver couldn't post directly is refused inside the approval: nothing changes, and it waits again", async () => {
  const progress = await part("MOVES_FORWARD", "Weekly repeats are out.");
  const member = await addMember(project.id, "MEMBER");
  const elsewhere = await createProject(owner);
  await prisma.ssoIdentity.create({ data: { projectId: elsewhere.id, externalId: "e2e-elsewhere", userId: member.id } });
  const asMember = { actor: { kind: "user" as const, userId: member.id }, projectId: project.id };
  await expect(call(applyCodeChangeAction, asMember, { id: progress.id, revision: postVersion([progress.id]) })).rejects.toMatchObject({ status: 403 });
  expect(await postNow()).toEqual({ status: "PLANNED", commentCount: 0, comments: [], links: [] });
  expect(await statuses(progress.id)).toEqual(["PENDING"]);
  expect((await review()).update).toMatchObject({ parts: [progress.id], status: "pending" });

  // On a post already in progress, where nothing moves and the comment is posted last: refused the same.
  await prisma.post.update({ where: { id: post.id }, data: { status: "IN_PROGRESS" } });
  const later = await part("MOVES_FORWARD", "Monthly ones are out too.");
  const { revision } = (await review()).update!;
  await expect(call(applyCodeChangeAction, asMember, { id: later.id, revision })).rejects.toMatchObject({ status: 403 });
  expect(await postNow()).toEqual({ status: "IN_PROGRESS", commentCount: 0, comments: [], links: [] });
  expect(await statuses(progress.id, later.id)).toEqual(["PENDING", "PENDING"]);
});

test("completing replaces a waiting progress update, its comment folded in; dismissing the completion brings the progress update back", async () => {
  const progress = await part("MOVES_FORWARD", "Weekly repeats are out.");
  const completes = await part("RESOLVES");
  expect((await review()).update).toMatchObject({ parts: [progress.id, completes.id], kind: "resolves", comment: "Weekly repeats are out.", emails: 1 });
  expect((await call(listCodeChangeTargets, team(), {})).feedback[0]).toMatchObject({ badge: "completing" });

  await call(dismissCodeChangeAction, team(), { id: completes.id });
  expect((await review()).update).toMatchObject({ parts: [progress.id], kind: "moves_forward", comment: "Weekly repeats are out." });

  // Completed with it: the post completed (its people emailed that it shipped), the progress comment posted with it.
  const again = await part("RESOLVES");
  await call(applyCodeChangeAction, team(), { id: progress.id, revision: postVersion([progress.id, again.id]) });
  expect(await postNow()).toMatchObject({ status: "COMPLETED", comments: [{ body: "Weekly repeats are out." }] });
  expect(mailbox.emails.filter((email) => email.to.includes(voter.email) && !email.subject.startsWith("Verify"))).toHaveLength(1);
});

test("the comment a completion or an approved progress update posts reaches the post's author once, in the email the move sends, not again as a comment email", async () => {
  const author = (address: string) => mailbox.emails.filter((email) => email.to.includes(address) && !email.subject.startsWith("Verify"));
  // The comment emails' minute, once their wait is over.
  const minutesLater = async () => {
    await prisma.comment.updateMany({ where: { postId: post.id, authorEmailDueAt: { not: null } }, data: { authorEmailDueAt: new Date(Date.now() - 1000) } });
    await handlers.commentEmailsDue({}, { info: () => {}, warn: () => {} });
  };
  const progress = await part("MOVES_FORWARD", "Weekly repeats are out.");
  await call(applyCodeChangeAction, team(), { id: progress.id, revision: postVersion([progress.id]) });
  await minutesLater();
  // Approved, the move emails its people quoting the comment: that's how the author hears, not a comment email too.
  const [started, ...others] = author(voter.email);
  expect(started!.subject).toBe("In progress: Recurring events");
  expect(started!.text).toContain("Weekly repeats are out.");
  expect(others).toEqual([]);

  // Completed with the team's comment: posted first, so the shipped email quotes it.
  const completes = await part("RESOLVES");
  await call(applyCodeChangeAction, team(), { id: completes.id, revision: postVersion([completes.id]), comment: "Monthly ones too: it's all out." });
  await minutesLater();
  const [, shipped, ...more] = author(voter.email);
  expect(shipped!.subject).toBe("Done: Recurring events");
  expect(shipped!.text).toContain("Monthly ones too: it's all out.");
  expect(more).toEqual([]);
});

test("a progress update going out by itself emails nobody of its move, so its comment reaches the post's author as a comment email", async () => {
  const progress = await part("MOVES_FORWARD", "Weekly repeats are out.");
  // As the runner applies it, trusted server code past the router (runOperation; `quietly`: nobody on the team approved
  // it, which no request through the router can say).
  await runOperation(applyCodeChangeAction, { ...team(), quietly: true } as ReturnType<typeof team>, { id: progress.id, revision: postVersion([progress.id]) });
  expect((await postNow()).status).toBe("IN_PROGRESS");
  await prisma.comment.updateMany({ where: { postId: post.id, authorEmailDueAt: { not: null } }, data: { authorEmailDueAt: new Date(Date.now() - 1000) } });
  await handlers.commentEmailsDue({}, { info: () => {}, warn: () => {} });
  expect(mailbox.emails.filter((email) => email.to.includes(voter.email) && !email.subject.startsWith("Verify")).map((email) => email.subject)).toEqual([
    "New comment on “Recurring events”",
  ]);
});

test("a completion's note never becomes a comment email to the author, however it's completed: completed again after a reopen too (the shipped email, as for everyone, doesn't go again)", async () => {
  const author = (address: string) => mailbox.emails.filter((email) => email.to.includes(address) && !email.subject.startsWith("Verify"));
  await call(updatePost, team(), { number: post.number, status: "completed" });
  await call(updatePost, team(), { number: post.number, status: "planned" });
  const completes = await part("RESOLVES");
  await call(applyCodeChangeAction, team(), { id: completes.id, revision: postVersion([completes.id]), comment: "Now it's really out, monthly ones too." });
  expect(await prisma.comment.count({ where: { postId: post.id, authorEmailDueAt: { not: null } } })).toBe(0);
  await prisma.comment.updateMany({ where: { postId: post.id }, data: { authorEmailQueuedAt: null } });
  await handlers.commentEmailsDue({}, { info: () => {}, warn: () => {} });
  expect(author(voter.email).map((email) => email.subject)).toEqual(["Done: Recurring events"]);
});

test("a held try's comment approved again as the completion's note (COMMENT_UNSURE) before any comment-email run isn't a comment email to the author, only quoted in the shipped email", async () => {
  const author = (address: string) => mailbox.emails.filter((email) => email.to.includes(address) && !email.subject.startsWith("Verify"));
  const completes = await part("RESOLVES");
  // A try that may have posted its comment, and did (saved as an ordinary comment, due to the author): held so.
  const decidedAt = new Date(Date.now() - 60_000);
  await prisma.codeChangeAction.update({
    where: { id: completes.id },
    data: { status: "PENDING", decidedById: owner.id, decidedAt, waitReason: COMMENT_UNSURE, payload: { heldComment: "It's all out." } },
  });
  await call(createComment, team(), { number: post.number, body: "It's all out." });
  expect(await prisma.comment.count({ where: { postId: post.id, authorEmailDueAt: { not: null } } })).toBe(1);
  // Approved with the box as it was: that comment is the note, quoted in the shipped email.
  await call(applyCodeChangeAction, team(), { id: completes.id, revision: (await review()).update!.revision, comment: "It's all out." });
  expect(await postNow()).toMatchObject({ status: "COMPLETED", commentCount: 1 });
  expect(await prisma.comment.count({ where: { postId: post.id, authorEmailDueAt: { not: null } } })).toBe(0);
  // The comment emails' minute, well past the batch's wait (whatever were still due, then).
  await prisma.comment.updateMany({ where: { postId: post.id, authorEmailDueAt: { not: null } }, data: { authorEmailDueAt: new Date(Date.now() - 1000) } });
  await handlers.commentEmailsDue({}, { info: () => {}, warn: () => {} });
  const [shipped, ...more] = author(voter.email);
  expect(shipped!.subject).toBe("Done: Recurring events");
  expect(shipped!.text).toContain("It's all out.");
  expect(more).toEqual([]);
});

test("a held try's comment emailed to the author before the team approves again (COMMENT_UNSURE) isn't quoted to them again in the shipped email", async () => {
  const author = (address: string) => mailbox.emails.filter((email) => email.to.includes(address) && !email.subject.startsWith("Verify"));
  const log = { info: () => {}, warn: () => {} };
  const completes = await part("RESOLVES");
  // A try that may have posted its comment, and did (saved as any comment, due to the author): held so.
  await prisma.codeChangeAction.update({
    where: { id: completes.id },
    data: { status: "PENDING", decidedById: owner.id, decidedAt: new Date(Date.now() - 60_000), waitReason: COMMENT_UNSURE, payload: { heldComment: "It's all out." } },
  });
  await call(createComment, team(), { number: post.number, body: "It's all out." });
  // The team takes a while: the comment emails' minute goes first, and the author gets it as a comment.
  await prisma.comment.updateMany({ where: { postId: post.id, authorEmailDueAt: { not: null } }, data: { authorEmailDueAt: new Date(Date.now() - 1000) } });
  await handlers.commentEmailsDue({}, log);
  expect(author(voter.email).map((email) => email.subject)).toEqual(["New comment on “Recurring events”"]);
  // Approved with the box as it was: that comment is the note; the shipped email doesn't quote it to them again.
  await call(applyCodeChangeAction, team(), { id: completes.id, revision: (await review()).update!.revision, comment: "It's all out." });
  expect(await postNow()).toMatchObject({ status: "COMPLETED", commentCount: 1 });
  const emails = author(voter.email);
  expect(emails.map((email) => email.subject)).toEqual(["New comment on “Recurring events”", "Done: Recurring events"]);
  expect(emails.filter((email) => email.text.includes("It's all out."))).toHaveLength(1);
});

test("a held try's comment reused as the note, whose completion then fails, and is dismissed: its due time is back, and the author gets it as a comment", async () => {
  const author = (address: string) => mailbox.emails.filter((email) => email.to.includes(address) && !email.subject.startsWith("Verify"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  const completes = await part("RESOLVES");
  // A try that may have posted its comment, and did (saved as any comment, due to the author): held so.
  await prisma.codeChangeAction.update({
    where: { id: completes.id },
    data: { status: "PENDING", decidedById: owner.id, decidedAt: new Date(Date.now() - 60_000), waitReason: COMMENT_UNSURE, payload: { heldComment: "It's all out." } },
  });
  const comment = await call(createComment, team(), { number: post.number, body: "It's all out." });
  // Approved again with the box as it was (that comment is the note), and the status move fails (the database refuses
  // the post's new status, as a dropped connection would fail it).
  await prisma.$executeRawUnsafe(`CREATE FUNCTION "test_fail_move"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'connection reset'; END $$`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER "test_fail_move" BEFORE UPDATE ON "post" FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status) EXECUTE FUNCTION "test_fail_move"()`);
  try {
    await expect(call(applyCodeChangeAction, team(), { id: completes.id, revision: (await review()).update!.revision, comment: "It's all out." })).rejects.toThrow();
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER "test_fail_move" ON "post"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION "test_fail_move"()`);
  }
  expect(await postNow()).toMatchObject({ status: "PLANNED", commentCount: 1 });
  expect((await prisma.comment.findUniqueOrThrow({ where: { id: comment.id } })).authorEmailDueAt).not.toBeNull();
  // Dismissed: it stays only a comment, so its email to the author goes.
  await call(dismissCodeChangeAction, team(), { id: completes.id });
  await prisma.comment.updateMany({ where: { postId: post.id, authorEmailDueAt: { not: null } }, data: { authorEmailDueAt: new Date(Date.now() - 1000) } });
  await handlers.commentEmailsDue({}, { info: () => {}, warn: () => {} });
  const [email, ...more] = author(voter.email);
  expect(more).toEqual([]);
  expect(email!.subject).toBe("New comment on “Recurring events”");
  expect(email!.text).toContain("It's all out.");
});

test("a completion's comment held unsure (saved, but that couldn't be told), then dismissed, is still emailed to the author as a comment", async () => {
  const author = (address: string) => mailbox.emails.filter((email) => email.to.includes(address) && !email.subject.startsWith("Verify"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  const completes = await part("RESOLVES");
  // Approving it posts the comment, which saves; then a read right after fails, and so does the check of whether it was saved.
  const saved = () => prisma.comment.count({ where: { postId: post.id, body: "It's all out." } });
  const findUnique = prisma.teamMember.findUnique.bind(prisma.teamMember) as (...args: unknown[]) => Promise<unknown>;
  vi.spyOn(prisma.teamMember, "findUnique").mockImplementation((async (...args: unknown[]) => {
    if ((await saved()) > 0) {
      throw new Error("connection reset");
    }
    return findUnique(...args);
  }) as never);
  const findFirst = prisma.comment.findFirst.bind(prisma.comment) as (...args: unknown[]) => Promise<unknown>;
  vi.spyOn(prisma.comment, "findFirst").mockImplementation((async (...args: unknown[]) => {
    if ((args[0] as { where?: { createdAt?: unknown } }).where?.createdAt) {
      throw new Error("connection reset");
    }
    return findFirst(...args);
  }) as never);
  await expect(call(applyCodeChangeAction, team(), { id: completes.id, revision: postVersion([completes.id]), comment: "It's all out." })).rejects.toThrow();
  vi.mocked(prisma.teamMember.findUnique).mockRestore();
  vi.mocked(prisma.comment.findFirst).mockRestore();
  expect(await saved()).toBe(1);
  expect((await prisma.codeChangeAction.findUniqueOrThrow({ where: { id: completes.id } })).waitReason).toBe(COMMENT_UNSURE);
  expect(await postNow()).toMatchObject({ status: "PLANNED" });
  // Dismissed: it stays only a comment, so its email to the author goes.
  await call(dismissCodeChangeAction, team(), { id: completes.id });
  await prisma.comment.updateMany({ where: { postId: post.id, authorEmailDueAt: { not: null } }, data: { authorEmailDueAt: new Date(Date.now() - 1000) } });
  await handlers.commentEmailsDue({}, { info: () => {}, warn: () => {} });
  const [email, ...more] = author(voter.email);
  expect(more).toEqual([]);
  expect(email!.subject).toBe("New comment on “Recurring events”");
  expect(email!.text).toContain("It's all out.");
});

test("a completion's comment comments.create refuses (its limits drifting from the review's) says why, posts nothing and leaves the update waiting", async () => {
  // No input reaches this today: the review's own limits are tighter. Simulated, so the check stays in front of posting.
  const refused = createComment.input.safeParse({ number: 1, body: "x".repeat(MAX_TEXT_LENGTH * 2 + 1) });
  vi.spyOn(createComment.input, "safeParse").mockReturnValueOnce(refused as ReturnType<typeof createComment.input.safeParse>);
  const completes = await part("RESOLVES");
  const result = await asTheApp((caller) => caller.codeChangeActions.apply.call(undefined, { project: project.slug, id: completes.id, comment: "It's out.", revision: postVersion([completes.id]) }));
  expect("error" in result && result.error).toBeTruthy();
  expect(await postNow()).toMatchObject({ status: "PLANNED", commentCount: 0, comments: [] });
  expect(await statuses(completes.id)).toEqual(["PENDING"]);
});

test("a part written to replace those waiting is the comment alone; dismissed, the ones before come back; one written meanwhile is joined", async () => {
  const first = await part("MOVES_FORWARD", "Weekly repeats are out.");
  const second = await part("MOVES_FORWARD", "Weekly and monthly repeats are out.", { payload: { comment: "Weekly and monthly repeats are out.", replaces: { [first.codeChangeId!]: first.createdAt.toISOString() } } });
  expect((await review()).update).toMatchObject({ parts: [first.id, second.id], comment: "Weekly and monthly repeats are out." });
  // Written while the second was being written (it saw only the first): it replaces the first, not the second.
  const third = await part("MOVES_FORWARD", "Yearly ones next.", { payload: { comment: "Yearly ones next.", replaces: { [first.codeChangeId!]: first.createdAt.toISOString() } } });
  expect((await review()).update).toMatchObject({ comment: "Weekly and monthly repeats are out.\n\nYearly ones next." });
  await call(dismissCodeChangeAction, team(), { id: third.id });
  await call(dismissCodeChangeAction, team(), { id: second.id });
  expect((await review()).update).toMatchObject({ parts: [first.id], comment: "Weekly repeats are out." });
});

test("a part's replacement saved in the same millisecond, its id sorting first, still replaces it", async () => {
  const at = new Date();
  const replacing = await part("MOVES_FORWARD", "Weekly and monthly repeats are out.", { createdAt: at });
  const replaced = await part("MOVES_FORWARD", "Weekly repeats are out.", { createdAt: at });
  await prisma.codeChangeAction.update({ where: { id: replacing.id }, data: { payload: { comment: "Weekly and monthly repeats are out.", replaces: { [replaced.codeChangeId!]: replaced.createdAt.toISOString() } } } });
  expect((await review()).update).toMatchObject({ comment: "Weekly and monthly repeats are out." });
});

test("two pull requests analysed again at once, each written over the other's earlier part: both new comments are joined, none lost", async () => {
  const before = new Date(Date.now() - 60_000);
  const at = new Date();
  const first = await part("MOVES_FORWARD", "Dark mode is out.", { createdAt: at });
  const second = await part("MOVES_FORWARD", "High contrast is out.", { createdAt: at });
  await prisma.codeChangeAction.update({ where: { id: first.id }, data: { payload: { comment: "Dark mode is out.", replaces: { [second.codeChangeId!]: before.toISOString() } } } });
  await prisma.codeChangeAction.update({ where: { id: second.id }, data: { payload: { comment: "High contrast is out.", replaces: { [first.codeChangeId!]: before.toISOString() } } } });
  expect((await review()).update).toMatchObject({ comment: "Dark mode is out.\n\nHigh contrast is out." });
});

test("a comment written over a part dismissed since waits for the team, saying so: its words may still say what that part did", async () => {
  const first = await part("MOVES_FORWARD", "Dark mode is out.", { probability: 0.97 });
  const second = await part("MOVES_FORWARD", "Dark mode and high contrast are out.", { probability: 0.97, payload: { comment: "Dark mode and high contrast are out.", replaces: { [first.codeChangeId!]: first.createdAt.toISOString() } } });
  await call(dismissCodeChangeAction, team(), { id: first.id });
  // Sure enough to go out by itself, but its comment still says what the dismissed part did.
  await scheduleByItself(project.id, second.codeChangeId!);
  expect(await prisma.codeChangeAction.findUniqueOrThrow({ where: { id: second.id }, select: { status: true, waitReason: true } })).toEqual({ status: "PENDING", waitReason: COMMENT_OUTDATED });
  // Nor is it offered to approve without opening it: its card unticked saying why, not in the list's Approve, and the
  // email has no one-click Approve for it.
  expect((await review()).update).toMatchObject({ applyLikely: false, waitReason: COMMENT_OUTDATED });
  expect((await call(listCodeChangeTargets, team(), {})).feedback).toEqual([expect.objectContaining({ path: `feedback/${post.id}`, likely: [] })]);
  await queueAutopilotNotices(second.codeChangeId!);
  await sendAutopilotEmails(new Date(Date.now() + 11 * 60_000));
  const email = mailbox.emails.find((one) => one.to.includes(owner.email) && one.from.startsWith('"Tuti Autopilot"'))!;
  expect(email.text).toContain("Dark mode and high contrast are out.");
  expect(email.text).not.toMatch(/Approve http/);
});

test("dismissing one pull request's part takes only its part out of the comment while it waits", async () => {
  const first = await part("MOVES_FORWARD", "Weekly repeats are out.");
  const second = await part("MOVES_FORWARD", "Monthly ones are out too.");
  const third = await part("MOVES_FORWARD", "Yearly ones next.");
  await call(dismissCodeChangeAction, team(), { id: second.id, reason: "Not yet" });
  expect((await review()).update).toMatchObject({ parts: [first.id, third.id], comment: "Weekly repeats are out.\n\nYearly ones next." });
  expect(await statuses(first.id, second.id, third.id)).toEqual(["PENDING", "DISMISSED", "PENDING"]);
});

test("an approval is for the update it was shown: a part landing or going since refuses it, and nothing is posted", async () => {
  const first = await part("MOVES_FORWARD", "Weekly repeats are out.");
  const shown = (await review()).update!.revision;
  const second = await part("MOVES_FORWARD", "Monthly ones are out too.");
  await expect(call(applyCodeChangeAction, team(), { id: first.id, revision: shown })).rejects.toThrow("The post's update changed since you reviewed it");
  await call(dismissCodeChangeAction, team(), { id: second.id });
  // As it was again: the same parts.
  await call(applyCodeChangeAction, team(), { id: first.id, revision: shown });
  expect((await postNow()).comments).toEqual([{ body: "Weekly repeats are out." }]);
});

test("Undo of a post's update applied as one puts all of it back, for every pull request in it, and the review says so first", async () => {
  const first = await part("MOVES_FORWARD", "Weekly repeats are out.");
  const second = await part("RESOLVES");
  await call(applyCodeChangeAction, team(), { id: first.id });
  expect(await postNow()).toMatchObject({ status: "COMPLETED", commentCount: 1, links: [first.url, second.url].sort() });

  // Each part's Undo says it's the whole update (the page's dialog: "all of it is undone").
  const decided = (await review()).actions;
  for (const id of [first.id, second.id]) {
    expect(decided.find((action) => action.id === id)).toMatchObject({ status: "applied", canUndo: true, together: [first.id, second.id] });
  }
  await call(undoCodeChangeAction, team(), { id: second.id });
  expect(await postNow()).toEqual({ status: "PLANNED", commentCount: 0, comments: [], links: [] });
  expect(await statuses(first.id, second.id)).toEqual(["UNDONE", "UNDONE"]);
  await expect(call(undoCodeChangeAction, team(), { id: first.id })).rejects.toThrow("Only an approved update can be undone");
});

test("the email shows the post's whole update, and its one click approves only that: after another part lands, it does nothing and says so", async () => {
  const first = await part("MOVES_FORWARD", "Weekly repeats are out.");
  const second = await part("MOVES_FORWARD", "Monthly ones are out too.");
  await queueAutopilotNotices(second.codeChangeId!);
  await sendAutopilotEmails(new Date(Date.now() + 11 * 60_000));
  const email = mailbox.emails.find((one) => one.to.includes(owner.email) && one.from.startsWith('"Tuti Autopilot"'))!;
  // Both pull requests' words: what Approve posts.
  expect(email.text).toMatch(/\+ Weekly repeats are out\.\s+Monthly ones are out too\./);
  // Its Approve is for that version.
  const token = new URL(email.text.match(/Approve (\S+)/)![1]!).searchParams.get("token")!;
  expect(readAutopilotButton(token)?.button).toBe(`approve:${second.id}@${postVersion([first.id, second.id])}`);

  // A third lands before the click: the click does nothing, and the review says the update changed.
  await part("MOVES_FORWARD", "Yearly ones next.");
  const landed = await click(second.codeChangeId!, token);
  expect(landed).toBe(`/app/${project.slug}/code-changes/feedback/${post.id}?done=changed&button=approve&update=${second.id}`);
  expect((await postNow()).comments).toEqual([]);
});

/** Opens a button's link as the browser would: where it lands. */
async function click(codeChangeId: string, token: string): Promise<string> {
  return act(new Request(`http://tuti.localhost/app/${project.slug}/code-changes/${codeChangeId}/act?token=${token}`), {
    params: Promise.resolve({ project: project.slug, id: codeChangeId }),
  }).then(
    () => "no redirect",
    (error: { digest?: string }) => error.digest?.match(/^NEXT_REDIRECT;\w+;([^;]+);/)?.[1] ?? Promise.reject(error),
  );
}

test("a part landing as an approval starts (after the update was read, before it's claimed) refuses it: never what's left of it beside the new part", async () => {
  const first = await part("MOVES_FORWARD", "Weekly repeats are out.");
  // The approval reads the post's update (its first read of the parts), then another pull request's part lands.
  const findMany = prisma.codeChangeAction.findMany.bind(prisma.codeChangeAction) as (...args: unknown[]) => Promise<unknown>;
  let landed: Awaited<ReturnType<typeof part>> | null = null;
  vi.spyOn(prisma.codeChangeAction, "findMany").mockImplementationOnce((async (...args: unknown[]) => {
    const read = await findMany(...args);
    landed = await part("MOVES_FORWARD", "Monthly ones are out too.");
    return read;
  }) as never);
  await expect(call(applyCodeChangeAction, team(), { id: first.id })).rejects.toThrow("The post's update changed since you reviewed it");
  expect(await statuses(first.id, landed!.id)).toEqual(["PENDING", "PENDING"]);
  expect(await postNow()).toMatchObject({ status: "PLANNED", comments: [], links: [] });
});

test("a failed approval puts every part back to waiting in one go, or none: never a post's update half applied", async () => {
  const first = await part("MOVES_FORWARD", "Weekly repeats are out.");
  const second = await part("MOVES_FORWARD", "Monthly ones are out too.");
  // Merged into another post meanwhile: posting there is refused, and the parts are put back…
  const other = await call(createPost, team(), { board: "feature-requests", title: "Calendar" });
  await prisma.post.update({ where: { id: post.id }, data: { duplicateOfId: (await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: other.number } })).id } });
  // …and putting the second back fails.
  const updateMany = prisma.codeChangeAction.updateMany.bind(prisma.codeChangeAction) as (...args: unknown[]) => unknown;
  let writes = 0;
  vi.spyOn(prisma.codeChangeAction, "updateMany").mockImplementation(((...args: unknown[]) =>
    ++writes === 2 ? Promise.reject(new Error("connection reset")) : updateMany(...args)) as never);
  await expect(call(applyCodeChangeAction, team(), { id: first.id })).rejects.toThrow("Couldn't put an Autopilot update back after a failure");
  // Neither went back: it's one update, applied as far as anyone can tell (never applied again on its own), and says to check it.
  expect(await statuses(first.id, second.id)).toEqual(["APPLIED", "APPLIED"]);
});

test("a failed approval puts each part back as it was when claimed: a hold put on it just before stays", async () => {
  const first = await part("MOVES_FORWARD", "Weekly repeats are out.");
  const second = await part("MOVES_FORWARD", "Monthly ones are out too.", { status: "SCHEDULED", dueAt: new Date(Date.now() + 3_600_000) });
  // Merged into another post meanwhile: the approval is refused after its claim, and puts the parts back.
  const other = await call(createPost, team(), { board: "feature-requests", title: "Calendar" });
  await prisma.post.update({ where: { id: post.id }, data: { duplicateOfId: (await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: other.number } })).id } });
  // Right after the approval first reads the post's update, the schedule holds the second back (the same parts: the
  // approval goes ahead). (A teammate's Stop there changes the update's version: refused before anything's claimed.)
  const findMany = prisma.codeChangeAction.findMany.bind(prisma.codeChangeAction) as (...args: unknown[]) => Promise<unknown>;
  vi.spyOn(prisma.codeChangeAction, "findMany").mockImplementationOnce((async (...args: unknown[]) => {
    const read = await findMany(...args);
    await prisma.codeChangeAction.update({ where: { id: second.id }, data: { status: "PENDING", dueAt: null, waitReason: "Another part of its update waits for you" } });
    return read;
  }) as never);
  await expect(call(applyCodeChangeAction, team(), { id: first.id })).rejects.toThrow("merged");
  expect(await prisma.codeChangeAction.findUniqueOrThrow({ where: { id: second.id }, select: { status: true, decidedById: true, waitReason: true, dueAt: true } })).toEqual({
    status: "PENDING",
    decidedById: null,
    waitReason: "Another part of its update waits for you",
    dueAt: null,
  });
  expect((await prisma.codeChangeAction.findUniqueOrThrow({ where: { id: first.id } })).status).toBe("PENDING");
});

test("a part a teammate stopped: the email has no one-click Approve for its update, and one shown before the Stop does nothing", async () => {
  const first = await part("MOVES_FORWARD", "Weekly repeats are out.");
  const second = await part("MOVES_FORWARD", "Monthly ones are out too.");
  // An Approve the email showed before the Stop: for both parts as they were then.
  const before = signAutopilotButton(owner.id, first.codeChangeId!, `approve:${first.id}@${postVersion([first.id, second.id])}`)!;
  await prisma.codeChangeAction.update({ where: { id: second.id }, data: { decidedById: owner.id, decidedAt: new Date(), waitReason: "Stopped by Olive Owner" } });
  await queueAutopilotNotices(first.codeChangeId!);
  await sendAutopilotEmails(new Date(Date.now() + 11 * 60_000));
  const email = mailbox.emails.find((one) => one.to.includes(owner.email) && one.from.startsWith('"Tuti Autopilot"'))!;
  // Its update shows (both pull requests' words), with Edit: Review on the page, which shows the Stop and asks.
  expect(email.text).toMatch(/\+ Weekly repeats are out\.\s+Monthly ones are out too\./);
  expect(email.text).not.toMatch(/Approve http/);
  expect(email.text).toMatch(/Review first → http\S+\/code-changes\/feedback\//);
  expect(await click(first.codeChangeId!, before)).toBe(`/app/${project.slug}/code-changes/feedback/${post.id}?done=changed&button=approve&update=${first.id}`);
  expect((await postNow()).comments).toEqual([]);
});

test("an email's Approve from before posts' updates were one (no version): only while the update is just the part it showed", async () => {
  const first = await part("MOVES_FORWARD", "Weekly repeats are out.");
  const second = await part("MOVES_FORWARD", "Monthly ones are out too.");
  // It showed the first part alone: the update is more than that now, so nothing's done and its review says so.
  const old = signAutopilotButton(owner.id, first.codeChangeId!, `approve:${first.id}`)!;
  expect(await click(first.codeChangeId!, old)).toBe(`/app/${project.slug}/code-changes/feedback/${post.id}?done=changed&button=approve&update=${first.id}`);
  expect(await statuses(first.id, second.id)).toEqual(["PENDING", "PENDING"]);
  expect((await postNow()).comments).toEqual([]);
  // Just that part again (the other dismissed): it goes, as it did.
  await call(dismissCodeChangeAction, team(), { id: second.id });
  expect(await click(first.codeChangeId!, old)).toBe(`/app/${project.slug}/code-changes/feedback/${post.id}?done=approved&button=approve&update=${first.id}`);
  expect((await postNow()).comments).toEqual([{ body: "Weekly repeats are out." }]);
});

test("an email's version-less Approve for a part alone is pinned to that part: another landing as it's clicked refuses it", async () => {
  const first = await part("MOVES_FORWARD", "Weekly repeats are out.");
  const old = signAutopilotButton(owner.id, first.codeChangeId!, `approve:${first.id}`)!;
  // Right after the click checks the update (the first part alone), another pull request's part lands.
  const findMany = prisma.codeChangeAction.findMany.bind(prisma.codeChangeAction) as (...args: unknown[]) => Promise<unknown>;
  let landed: Awaited<ReturnType<typeof part>> | null = null;
  vi.spyOn(prisma.codeChangeAction, "findMany").mockImplementationOnce((async (...args: unknown[]) => {
    const read = await findMany(...args);
    landed = await part("MOVES_FORWARD", "Monthly ones are out too.");
    return read;
  }) as never);
  expect(await click(first.codeChangeId!, old)).toBe(`/app/${project.slug}/code-changes/feedback/${post.id}?done=changed&button=approve&update=${first.id}`);
  expect(await statuses(first.id, landed!.id)).toEqual(["PENDING", "PENDING"]);
  expect((await postNow()).comments).toEqual([]);
});

test("a post's update whose comments joined are longer than a comment can be: it waits for the team, saying so, and is approved once shortened", async () => {
  const long = (word: string) => `${word} `.repeat(520).trim();
  const first = await part("MOVES_FORWARD", long("weekly"), { probability: 0.97 });
  const second = await part("MOVES_FORWARD", long("monthly"), { probability: 0.97 });
  const { comment } = (await review()).update!;
  expect(comment.length).toBeGreaterThan(5000);
  const why = `Its comment is too long to post (${comment.length.toLocaleString("en")} of 5,000 characters): shorten it`;
  // Sure enough to go out by itself, but not as it is: it waits, each part saying why.
  for (const { codeChangeId } of [first, second]) {
    await scheduleByItself(project.id, codeChangeId!);
  }
  expect((await prisma.codeChangeAction.findMany({ where: { id: { in: [first.id, second.id] } }, select: { status: true } })).map((row) => row.status)).toEqual(["PENDING", "PENDING"]);
  // Its review says why (on the update's card), which opens unticked: it can't be approved as it is.
  expect((await review()).update).toMatchObject({ waitReason: why, applyLikely: false });
  // The post's card says it too, in the server's words (counted again as the team edits it), its Approve off.
  expect(postWaits({ kind: "moves_forward", parts: [{ status: "pending" }], text: comment, commented: true, waitReason: why })).toMatchObject({ lines: [`${why}.`], blocked: true });
  expect(POST_COMMENT_LIMIT).toBe(POST_COMMENT_MAX);
  // Nor is it offered by Autopilot's list to approve from there (it'd only be refused).
  expect((await call(listCodeChangeTargets, team(), {})).feedback).toEqual([expect.objectContaining({ path: `feedback/${post.id}`, likely: [] })]);
  // Approved as it is: refused, saying why; shortened, it's posted.
  await expect(call(applyCodeChangeAction, team(), { id: first.id })).rejects.toThrow(why);
  await call(applyCodeChangeAction, team(), { id: first.id, comment: "Weekly and monthly repeats are out." });
  expect((await postNow()).comments).toEqual([{ body: "Weekly and monthly repeats are out." }]);
});

test("approved from its page with its comment as shown, too long to post: refused saying so (how long), and shortened in Edit it goes", async () => {
  const long = (word: string) => `${word} `.repeat(520).trim();
  const first = await part("MOVES_FORWARD", long("weekly"));
  await part("MOVES_FORWARD", long("monthly"));
  const { comment, revision } = (await review()).update!;
  // The page's Approve sends the card's comment and the update's version.
  const refused = await asTheApp((caller) => caller.codeChangeActions.applyMany({ project: project.slug, actions: [{ id: first.id, comment, revision }] }));
  // (Refused as the call's input: the page shows it as its error.)
  expect(refused).toEqual({ error: `Its comment is too long to post (${comment.length.toLocaleString("en")} of 5,000 characters): shorten it` });
  expect((await postNow()).comments).toEqual([]);
  expect(await asTheApp((caller) => caller.codeChangeActions.applyMany({ project: project.slug, actions: [{ id: first.id, comment: "Weekly and monthly repeats are out.", revision }] }))).toEqual({ results: [{ id: first.id, status: "applied" }] });
  expect((await postNow()).comments).toEqual([{ body: "Weekly and monthly repeats are out." }]);
});

test("a failed approval puts a teammate's stopped part back stopped when it was (its time kept)", async () => {
  const first = await part("MOVES_FORWARD", "Weekly repeats are out.");
  const stoppedAt = new Date(Date.now() - 3_600_000);
  const second = await part("MOVES_FORWARD", "Monthly ones are out too.", { decidedById: owner.id, decidedAt: stoppedAt, waitReason: "Stopped by Olive Owner" });
  // Approved from the page (the stopped part with it), then refused after the claim: the post was merged meanwhile.
  const other = await call(createPost, team(), { board: "feature-requests", title: "Calendar" });
  await prisma.post.update({ where: { id: post.id }, data: { duplicateOfId: (await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: other.number } })).id } });
  await expect(call(applyCodeChangeAction, team(), { id: first.id, revision: (await review()).update!.revision })).rejects.toThrow("merged");
  expect(await prisma.codeChangeAction.findUniqueOrThrow({ where: { id: second.id }, select: { status: true, decidedById: true, decidedAt: true, waitReason: true } })).toEqual({
    status: "PENDING",
    decidedById: owner.id,
    decidedAt: stoppedAt,
    waitReason: "Stopped by Olive Owner",
  });
});

test("a completion approved with a comment the team wrote: posted with it, and undone with it", async () => {
  const completes = await part("RESOLVES");
  await call(applyCodeChangeAction, team(), { id: completes.id, comment: "Recurring events are out: pick Repeat on any event." });
  expect(await postNow()).toMatchObject({ status: "COMPLETED", comments: [{ body: "Recurring events are out: pick Repeat on any event." }] });
  await call(undoCodeChangeAction, team(), { id: completes.id });
  expect(await postNow()).toMatchObject({ status: "PLANNED", comments: [] });
});

test("dismissing a post's whole update as reviewed takes every part out at once: none is left to go out by itself, and one changed since is refused", async () => {
  // Unsure, so it waits; the other would go out by itself once it's the only part left.
  const unsure = await part("MOVES_FORWARD", "Weekly repeats are out.", { probability: 0.6 });
  const sure = await part("MOVES_FORWARD", "Monthly ones are out too.", { probability: 0.99 });
  // And one going out by itself at its time.
  const going = await part("MOVES_FORWARD", "Daily ones are out.", { probability: 0.99, status: "SCHEDULED", dueAt: new Date(Date.now() + 86_400_000) });
  const { revision } = (await review()).update!;
  // A part landing since: refused, nothing dismissed.
  const third = await part("MOVES_FORWARD", "Yearly ones are out.", { probability: 0.6 });
  await expect(call(dismissCodeChangeAction, team(), { id: unsure.id, revision })).rejects.toMatchObject({ status: 409, code: "changed" });
  expect(await statuses(unsure.id, sure.id, going.id, third.id)).toEqual(["PENDING", "PENDING", "SCHEDULED", "PENDING"]);
  // An empty version (from the page) is refused too, never dismissing only that part instead.
  expect(await asTheApp((caller) => caller.codeChangeActions.dismiss({ project: project.slug, id: unsure.id, revision: "" }))).toEqual({ error: expect.any(String) });
  expect(await statuses(unsure.id, sure.id, going.id, third.id)).toEqual(["PENDING", "PENDING", "SCHEDULED", "PENDING"]);
  // As it is now: all of it, the one going out by itself too, nothing scheduled.
  const now = (await review()).update!.revision;
  expect(await call(dismissCodeChangeAction, team(), { id: unsure.id, reason: "Not yet", revision: now })).toEqual({ id: unsure.id, status: "dismissed" });
  expect(await statuses(unsure.id, sure.id, going.id, third.id)).toEqual(["DISMISSED", "DISMISSED", "DISMISSED", "DISMISSED"]);
  expect(await prisma.codeChangeAction.count({ where: { postId: post.id, status: "SCHEDULED" } })).toBe(0);
  expect((await review()).update).toBeNull();
  expect(await postNow()).toMatchObject({ status: "PLANNED", comments: [] });
});
