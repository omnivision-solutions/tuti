import { prisma } from "@tuti/db";
import { readAutopilotButton, signAutopilotButton } from "@tuti/jobs";
import { log } from "@tuti/shared";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { GET as act } from "@/app/app/(workspace)/[project]/code-changes/[id]/act/route";
import OldChangePage from "@/app/app/(workspace)/[project]/code-changes/[id]/page";
import { publishCodeChangeActionNow, stopCodeChangeAction } from "@/server/operations/code-changes";
import { createPost } from "@/server/operations/create";
import { call } from "@/test/call";
import { actAs, callerAs, createProject, signUp, type TestUser } from "@/test/helpers";

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
let number = 0;

beforeEach(async () => {
  owner = await signUp("Olive Owner");
  project = await createProject(owner);
  actAs(owner);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const team = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });

/** A ready change: a request it closes (waiting) and a progress update going out by itself tomorrow. */
async function change() {
  number++;
  const post = await call(createPost, team(), { board: "feature-requests", title: `Dark mode ${number}` });
  const postId = (await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: post.number } })).id;
  return prisma.codeChange.create({
    data: {
      projectId: project.id,
      repoId: 1,
      repo: "acme/app",
      number,
      url: `https://github.com/acme/app/pull/${number}`,
      title: "Add a dark theme",
      author: "octo",
      mergedAt: new Date(),
      state: "READY",
      actions: {
        create: [
          { kind: "LINKS", postId, probability: 0.9 },
          { kind: "MOVES_FORWARD", postId, probability: 0.97, status: "SCHEDULED", dueAt: new Date(Date.now() + 86_400_000), payload: { comment: "Out soon" } },
        ],
      },
    },
    include: { actions: true },
  });
}

/** Another post, for a second update of a change. */
const otherPost = async () => {
  const post = await call(createPost, team(), { board: "feature-requests", title: "Themes" });
  return (await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: post.number } })).id;
};

/** Opens a button's link as the browser would: where it lands. */
async function click(codeChangeId: string, token: string): Promise<string> {
  return act(new Request(`http://tuti.localhost/app/${project.slug}/code-changes/${codeChangeId}/act?token=${token}`), {
    params: Promise.resolve({ project: project.slug, id: codeChangeId }),
  }).then(
    () => "no redirect",
    (error: { digest?: string }) => error.digest?.match(/^NEXT_REDIRECT;\w+;([^;]+);/)?.[1] ?? Promise.reject(error),
  );
}

const statusOf = async (id: string) => (await prisma.codeChangeAction.findUniqueOrThrow({ where: { id } })).status;

test("a button's token is for its recipient, its change and itself, for a week; anything else isn't one", () => {
  const token = signAutopilotButton("user-1", "change-1", "publish:a,b")!;
  expect(readAutopilotButton(token)).toEqual({ userId: "user-1", codeChangeId: "change-1", button: "publish:a,b", expired: false });
  expect(readAutopilotButton(token, new Date(Date.now() + 8 * 86_400_000))?.expired).toBe(true);
  // Changed, it isn't one of ours.
  const [payload, signature] = token.split(".");
  const other = Buffer.from(JSON.stringify({ u: "user-2", c: "change-1", b: "publish:a,b", e: Date.now() + 1e9 })).toString("base64url");
  expect(readAutopilotButton(`${other}.${signature}`)).toBeNull();
  expect(readAutopilotButton(`${payload}.nope`)).toBeNull();
  // As long in letters as a signature but not in bytes: not one either (and no error).
  expect(readAutopilotButton(`${payload}.${"a".repeat(signature!.length - 1)}é`)).toBeNull();
});

test("Approve: one click for its recipient, signed in, then its post's review says it's done; a second click does nothing again", async () => {
  const { id, actions } = await change();
  const link = actions.find((action) => action.kind === "LINKS")!;
  const token = signAutopilotButton(owner.id, id, `approve:${link.id}`)!;
  expect(await click(id, token)).toBe(`/app/${project.slug}/code-changes/feedback/${link.postId}?done=approved&button=approve&update=${link.id}`);
  expect(await statusOf(link.id)).toBe("APPLIED");
  expect(await click(id, token)).toBe(`/app/${project.slug}/code-changes/feedback/${link.postId}?done=already&button=approve&update=${link.id}`);
});

test("signed out (a mail scanner, or the recipient on another device): sign in first, nothing done until then", async () => {
  const { id, actions } = await change();
  const link = actions.find((action) => action.kind === "LINKS")!;
  const token = signAutopilotButton(owner.id, id, `approve:${link.id}`)!;
  actAs(null);
  const landing = await click(id, token);
  expect(landing).toBe(`/app/auth/sign-in?next=${encodeURIComponent(`/app/${project.slug}/code-changes/${id}/act?token=${token}`)}`);
  expect(await statusOf(link.id)).toBe("PENDING");
});

test("an email sent before Autopilot reviewed by post and article: its Edit opens that update's review; the rest its activity page", async () => {
  const { id, actions } = await change();
  const link = actions.find((action) => action.kind === "LINKS")!;
  const open = (searchParams: Record<string, string>) =>
    OldChangePage({ params: Promise.resolve({ project: project.slug, id }), searchParams: Promise.resolve(searchParams) }).then(
      () => "no redirect",
      (error: { digest?: string }) => error.digest?.match(/^NEXT_REDIRECT;\w+;([^;]+);/)?.[1] ?? Promise.reject(error),
    );
  expect(await open({ select: link.id })).toBe(`/app/${project.slug}/code-changes/feedback/${link.postId}`);
  expect(await open({ select: "likely" })).toBe(`/app/${project.slug}/code-changes/activity/${id}?select=likely`);
  expect(await open({})).toBe(`/app/${project.slug}/code-changes/activity/${id}`);
  // Another change's update, or one replaced since: its activity page.
  expect(await open({ select: "gone" })).toBe(`/app/${project.slug}/code-changes/activity/${id}?select=gone`);
});

test("someone else's button, or an old one, only opens Approve's update's review, or the activity page", async () => {
  const { id, actions } = await change();
  const link = actions.find((action) => action.kind === "LINKS")!;
  const teammate = await signUp("Tess Team");
  await prisma.teamMember.create({ data: { projectId: project.id, userId: teammate.id, role: "ADMIN" } });
  actAs(teammate);
  expect(await click(id, signAutopilotButton(owner.id, id, `approve:${link.id}`)!)).toBe(`/app/${project.slug}/code-changes/feedback/${link.postId}`);
  // Stop or Publish now: the pull request's activity page, each post or article a link to its review.
  const scheduled = actions.find((action) => action.status === "SCHEDULED")!;
  expect(await click(id, signAutopilotButton(owner.id, id, `stop:${scheduled.id}`)!)).toBe(`/app/${project.slug}/code-changes/activity/${id}`);
  expect(await statusOf(scheduled.id)).toBe("SCHEDULED");
  actAs(owner);
  const old = signAutopilotButton(owner.id, id, `approve:${link.id}`, new Date(Date.now() - 8 * 86_400_000))!;
  expect(await click(id, old)).toBe(`/app/${project.slug}/code-changes/feedback/${link.postId}`);
  expect(await click(id, "not-a-token")).toBe(`/app/${project.slug}/code-changes/activity/${id}`);
  expect(await statusOf(link.id)).toBe("PENDING");
});

const scheduledOf = (c: Awaited<ReturnType<typeof change>>) => c.actions.find((a) => a.kind === "MOVES_FORWARD")!.id;

test("Stop and Publish now act on what the email showed; once it's gone, a click says so (who, and when) and does nothing", async () => {
  const stopped = await change();
  const stop = signAutopilotButton(owner.id, stopped.id, `stop:${scheduledOf(stopped)}`)!;
  expect(await click(stopped.id, stop)).toBe(`/app/${project.slug}/code-changes/activity/${stopped.id}?done=stopped&button=stop`);
  expect(await statusOf(scheduledOf(stopped))).toBe("PENDING");
  // Clicked again: done already, by whom (the page says "stopped by Olive Owner").
  expect(await click(stopped.id, stop)).toBe(`/app/${project.slug}/code-changes/activity/${stopped.id}?done=already&button=stop&update=${scheduledOf(stopped)}`);
  expect(await prisma.codeChangeAction.findUniqueOrThrow({ where: { id: scheduledOf(stopped) } })).toMatchObject({ decidedById: owner.id, waitReason: "Stopped by Olive Owner" });

  const published = await change();
  const publish = signAutopilotButton(owner.id, published.id, `publish:${scheduledOf(published)}`)!;
  expect(await click(published.id, publish)).toBe(`/app/${project.slug}/code-changes/activity/${published.id}?done=published&button=publish`);
  expect(await statusOf(scheduledOf(published))).toBe("APPLIED");
  expect(await click(published.id, publish)).toBe(`/app/${project.slug}/code-changes/activity/${published.id}?done=already&button=publish&update=${scheduledOf(published)}`);
});

test("an email's buttons act only on what it showed: analysed again, a new scheduled update isn't published, and a replaced one's Approve says so", async () => {
  const c = await change();
  const publish = signAutopilotButton(owner.id, c.id, `publish:${scheduledOf(c)}`)!;
  const approve = signAutopilotButton(owner.id, c.id, `approve:${c.actions.find((a) => a.kind === "LINKS")!.id}`)!;
  // Analysed again: its updates replaced by new ones.
  await prisma.codeChangeAction.deleteMany({ where: { codeChangeId: c.id } });
  const fresh = await prisma.codeChangeAction.create({
    data: { codeChangeId: c.id, kind: "MOVES_FORWARD", postId: c.actions[0]!.postId, probability: 0.97, status: "SCHEDULED", dueAt: new Date(Date.now() + 86_400_000), payload: { comment: "New words" } },
  });
  // What replaced them goes out by itself: the page says so, not "nothing more to do".
  expect(await click(c.id, publish)).toBe(`/app/${project.slug}/code-changes/activity/${c.id}?done=replaced&button=publish`);
  expect(await statusOf(fresh.id)).toBe("SCHEDULED");
  expect(await click(c.id, approve)).toBe(`/app/${project.slug}/code-changes/activity/${c.id}?done=replaced&button=approve`);
});

test("Publish now that's refused (nothing to post, say) says nothing went out, and the update waits for the team", async () => {
  const c = await change();
  // Its words were cleared since it was scheduled: applying refuses it ("Write the comment to post first").
  await prisma.codeChangeAction.update({ where: { id: scheduledOf(c) }, data: { payload: { comment: "" } } });
  const landing = await click(c.id, signAutopilotButton(owner.id, c.id, `publish:${scheduledOf(c)}`)!);
  expect(landing).toBe(`/app/${project.slug}/code-changes/activity/${c.id}?done=refused&button=publish&held=1`);
  expect(await statusOf(scheduledOf(c))).toBe("PENDING");
});

/** Posting the progress update's comment fails; with `unsure`, so does the check of whether it was saved. */
function commentFails({ unsure }: { unsure: boolean }) {
  vi.spyOn(log, "error").mockImplementation(() => {});
  const transaction = prisma.$transaction.bind(prisma) as (...args: unknown[]) => Promise<unknown>;
  // Saving a comment (in a transaction) fails; anything else goes through.
  const failing = (tx: object) =>
    new Proxy(tx, {
      get: (target, key) => {
        const value = Reflect.get(target, key) as object;
        return key === "comment"
          ? new Proxy(value, { get: (comment, method) => (method === "create" ? () => Promise.reject(new Error("connection reset")) : Reflect.get(comment, method)) })
          : value;
      },
    });
  vi.spyOn(prisma, "$transaction").mockImplementation(((first: unknown, ...rest: unknown[]) =>
    typeof first === "function" ? transaction((tx: object) => (first as (tx: object) => unknown)(failing(tx)), ...rest) : transaction(first, ...rest)) as never);
  if (unsure) {
    const findFirst = prisma.comment.findFirst.bind(prisma.comment) as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(prisma.comment, "findFirst").mockImplementation((async (...args: unknown[]) => {
      if ((args[0] as { where?: { createdAt?: unknown } }).where?.createdAt) {
        throw new Error("connection reset");
      }
      return findFirst(...args);
    }) as never);
  }
}

test("Approve whose comment may or may not have gone says to check it first; one that failed for now says to try again", async () => {
  const unsure = await change();
  const progress = scheduledOf(unsure);
  await prisma.codeChangeAction.update({ where: { id: progress }, data: { status: "PENDING", dueAt: null } });
  commentFails({ unsure: true });
  expect(await click(unsure.id, signAutopilotButton(owner.id, unsure.id, `approve:${progress}`)!)).toBe(
    `/app/${project.slug}/code-changes/feedback/${unsure.actions[0]!.postId}?done=unknown&button=approve&update=${progress}`,
  );
  vi.restoreAllMocks();

  const failed = await change();
  const again = scheduledOf(failed);
  await prisma.codeChangeAction.update({ where: { id: again }, data: { status: "PENDING", dueAt: null } });
  commentFails({ unsure: false });
  expect(await click(failed.id, signAutopilotButton(owner.id, failed.id, `approve:${again}`)!)).toBe(
    `/app/${project.slug}/code-changes/feedback/${failed.actions[0]!.postId}?done=failed&button=approve&update=${again}`,
  );
  expect(await statusOf(again)).toBe("PENDING");
});

test("Publish now that can't tell whether an update went says to check it, and doesn't stop half-way with an error", async () => {
  const c = await change();
  commentFails({ unsure: true });
  const landing = await click(c.id, signAutopilotButton(owner.id, c.id, `publish:${scheduledOf(c)}`)!);
  expect(landing).toBe(`/app/${project.slug}/code-changes/activity/${c.id}?done=unsure&button=publish&unsure=1`);
});

test("Stop when one update it named was replaced and another decided says it was replaced; replaced by nothing scheduled, Publish now says so too", async () => {
  const c = await change();
  const a = scheduledOf(c);
  // A second one going out by itself, which a teammate stops.
  const b = await prisma.codeChangeAction.create({
    data: { codeChangeId: c.id, kind: "MOVES_FORWARD", postId: c.actions[0]!.postId, probability: 0.96, status: "PENDING", decidedById: owner.id, waitReason: "Stopped by Olive Owner", payload: { comment: "Later" } },
  });
  const stop = signAutopilotButton(owner.id, c.id, `stop:${a},${b.id}`)!;
  // Analysed again: the one still scheduled replaced, the stopped one kept.
  await prisma.codeChangeAction.delete({ where: { id: a } });
  const replacement = await prisma.codeChangeAction.create({
    data: { codeChangeId: c.id, kind: "MOVES_FORWARD", postId: c.actions[0]!.postId, probability: 0.97, status: "SCHEDULED", dueAt: new Date(Date.now() + 86_400_000), payload: { comment: "New words" } },
  });
  expect(await click(c.id, stop)).toBe(`/app/${project.slug}/code-changes/activity/${c.id}?done=replaced&button=stop`);
  expect(await statusOf(replacement.id)).toBe("SCHEDULED");

  // Analysed again once more: what it finds now waits for the team (nothing goes out by itself). Publish now, the
  // stopped one kept or not, says so rather than "nothing more to do".
  await prisma.codeChangeAction.update({ where: { id: replacement.id }, data: { status: "PENDING", dueAt: null } });
  for (const button of [`publish:${a}`, `publish:${a},${b.id}`, `publish:${b.id},${a}`] as const) {
    expect(await click(c.id, signAutopilotButton(owner.id, c.id, button)!)).toBe(`/app/${project.slug}/code-changes/activity/${c.id}?done=replaced&button=publish`);
  }
});

test("Stop whose other update a teammate published first says that one went out already", async () => {
  const c = await change();
  const a = scheduledOf(c);
  // On another post (one post's parts are one update, and go out together).
  const b = await prisma.codeChangeAction.create({
    data: { codeChangeId: c.id, kind: "MOVES_FORWARD", postId: await otherPost(), probability: 0.96, status: "SCHEDULED", dueAt: new Date(Date.now() + 86_400_000), payload: { comment: "Later" } },
  });
  await call(publishCodeChangeActionNow, team(), { id: a });
  expect(await click(c.id, signAutopilotButton(owner.id, c.id, `stop:${a},${b.id}`)!)).toBe(`/app/${project.slug}/code-changes/activity/${c.id}?done=stopped&button=stop&went=1`);
  expect(await statusOf(b.id)).toBe("PENDING");
});

test("Publish now when a teammate published one it named and stopped the other says the stopped one waits; Stop, the mirror, that one went out", async () => {
  const c = await change();
  const a = scheduledOf(c);
  // On another post (one post's parts are one update, and go out together).
  const b = await prisma.codeChangeAction.create({
    data: { codeChangeId: c.id, kind: "MOVES_FORWARD", postId: await otherPost(), probability: 0.96, status: "SCHEDULED", dueAt: new Date(Date.now() + 86_400_000), payload: { comment: "Later" } },
  });
  await call(publishCodeChangeActionNow, team(), { id: a });
  await call(stopCodeChangeAction, team(), { id: b.id });
  expect(await click(c.id, signAutopilotButton(owner.id, c.id, `publish:${a},${b.id}`)!)).toBe(`/app/${project.slug}/code-changes/activity/${c.id}?done=already&button=publish&update=${a}&kept=1`);
  expect(await click(c.id, signAutopilotButton(owner.id, c.id, `stop:${b.id},${a}`)!)).toBe(`/app/${project.slug}/code-changes/activity/${c.id}?done=already&button=stop&update=${b.id}&went=1`);
});

test("refused without its token, and to someone off the team even with their own button: nothing done", async () => {
  const c = await change();
  const { id } = c;
  const link = c.actions.find((action) => action.kind === "LINKS")!;
  const scheduled = scheduledOf(c);
  expect(await click(id, "")).toBe(`/app/${project.slug}/code-changes/activity/${id}`);

  // Sent while they were on the team, clicked once they'd left: the router refuses them, as the project's pages do.
  const former = await signUp("Fern Former");
  actAs(former);
  for (const button of [`approve:${link.id}`, `publish:${scheduled}`, `stop:${scheduled}`] as const) {
    await expect(click(id, signAutopilotButton(former.id, id, button)!)).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_HTTP_ERROR_FALLBACK;404/) });
  }
  expect(await statusOf(link.id)).toBe("PENDING");
  expect(await statusOf(scheduled)).toBe("SCHEDULED");
});

test("what a button names comes with a post update's parts only when asked (Approve): Publish now and Stop don't read them", async () => {
  const c = await change();
  const scheduled = scheduledOf(c);
  const caller = await callerAs(owner);
  const read = async (parts?: boolean) => (await caller.codeChanges.button({ project: project.slug, id: c.id, actions: [scheduled], parts })).actions;
  expect((await read()).map((action) => action.parts)).toEqual([null]);
  expect((await read(false)).map((action) => action.parts)).toEqual([null]);
  expect((await read(true)).map((action) => action.parts)).toEqual([[scheduled]]);
});

test("Publish now on an update decided between the button's read and the act says it went already, holding nothing", async () => {
  const c = await change();
  const a = scheduledOf(c);
  await call(publishCodeChangeActionNow, team(), { id: a });
  // The button's read still sees it scheduled (a teammate published it a moment after): publishNow refuses it, not_scheduled.
  const findMany = prisma.codeChangeAction.findMany.bind(prisma.codeChangeAction) as (...args: unknown[]) => Promise<{ id: string; status: string }[]>;
  vi.spyOn(prisma.codeChangeAction, "findMany").mockImplementationOnce((async (...args: unknown[]) =>
    (await findMany(...args)).map((action) => (action.id === a ? { ...action, status: "SCHEDULED" } : action))) as never);
  expect(await click(c.id, signAutopilotButton(owner.id, c.id, `publish:${a}`)!)).toBe(`/app/${project.slug}/code-changes/activity/${c.id}?done=already&button=publish&update=${a}`);
});

test("the button counts an update as done when Publish now fails after it went (`saved: true`)", async () => {
  const c = await change();
  vi.spyOn(log, "error").mockImplementation(() => {});
  // The operation fails after the update went (`saved: true`).
  vi.spyOn(prisma.codeChangeAction, "findFirst").mockRejectedValueOnce(Object.assign(new Error("connection reset"), { saved: true }));
  expect(await click(c.id, signAutopilotButton(owner.id, c.id, `publish:${scheduledOf(c)}`)!)).toBe(`/app/${project.slug}/code-changes/activity/${c.id}?done=published&button=publish`);
});
