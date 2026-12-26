import { prisma } from "@tuti/db";
import { aiPaused } from "@tuti/jobs";
import { configFile } from "@tuti/testkit";
import { expect, onTestFinished, test, vi } from "vitest";

import { GET as openStream } from "@/app/api/live/route";
import { LiveRefresh } from "@/components/inbox/live-refresh";
import { heardUntil, listening, notifyInboxNow } from "@/server/live";
import { serverCaller } from "@/server/trpc/server";
import { actAs, addMember, callerAs, createProject, signUp } from "@/test/helpers";

import ProjectLayout, { generateMetadata } from "./layout";

// React's `cache` keeps a request's results only inside a server render; anywhere else it just calls the function. Inside
// `request.run` it keeps them as it does there (by primitive arguments), so what a page and its layout share is shared here.
const request = await vi.hoisted(async () => new (await import("node:async_hooks")).AsyncLocalStorage<Map<unknown, Map<string, unknown>>>());
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  cache: (read: (...args: unknown[]) => unknown) => (...args: unknown[]) => {
    const kept = request.getStore();
    if (!kept) return read(...args);
    const results = kept.get(read) ?? new Map<string, unknown>();
    kept.set(read, results);
    const key = JSON.stringify(args);
    if (!results.has(key)) results.set(key, read(...args));
    return results.get(key);
  },
}));

/** Every project page's frame reads through the router (project.shell): the team's only. */
test("a project's frame is its team's: the tab names the project; off the team, not found and no title; signed out, the sign-in page", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const params = Promise.resolve({ project: project.slug });
  const layout = () => ProjectLayout({ children: "page", params } as never);
  actAs(await addMember(project.id, "MEMBER"));
  await expect(layout()).resolves.toBeTruthy();
  expect(await generateMetadata({ params } as never)).toEqual({ title: { template: `%s · ${project.name}`, default: project.name } });
  actAs(await signUp("Outsider"));
  await expect(layout()).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  expect(await generateMetadata({ params } as never)).toEqual({});
  actAs(null);
  await expect(layout()).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/app\/auth\/sign-in;/) });
});

// project.shell is a query: what's paused is read, never the free credits a first look at the balance gives.
test("opening a project gives it no credits: a project not given its free ones yet isn't paused, and still has none", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ credits: { enabled: true, free: 100 } }));
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  actAs(owner);
  const params = Promise.resolve({ project: project.slug });
  await expect(ProjectLayout({ children: "page", params } as never)).resolves.toBeTruthy();
  expect(await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { freeCreditsGrantedAt: true } })).toEqual({ freeCreditsGrantedAt: null });
  expect(await prisma.creditGrant.count({ where: { projectId: project.id } })).toBe(0);
  const paused = async () => (await (await callerAs(owner)).project.shell({ project: project.slug })).paused;
  expect(await paused()).toBeNull();
  // Given them (the first check that may write) and spent: paused, and the frame says what.
  await aiPaused(project.id);
  await prisma.creditGrant.updateMany({ where: { projectId: project.id }, data: { remaining: 0 } });
  expect(await paused()).toMatch(/ are paused$/);
});

/** What the stream of the page `layout` frames says as it opens. */
async function opening(slug: string, layout: ReturnType<typeof ProjectLayout>) {
  const live = [(await layout).props.children].flat().find((child) => child?.type === LiveRefresh);
  const client = new AbortController();
  onTestFinished(() => client.abort());
  const response = await openStream(new Request(`http://localhost/api/live?project=${slug}&heard=${live.props.heard}`, { signal: client.signal }));
  return new TextDecoder().decode((await response.body!.getReader().read()).value);
}

/** A change to the project's Inbox, heard by the server. */
async function changed(projectId: string) {
  const before = heardUntil();
  await notifyInboxNow({ projectId, conversationId: "any", userId: null, visitorHash: null });
  await vi.waitFor(() => expect(heardUntil()).not.toBe(before));
}

const CURRENT = 'event: ready\ndata: {"current":true}\n';
const MAY_HAVE_MISSED = "event: ready\ndata: {}\n";

test("a change heard as the page renders, before it's read, isn't taken for one the page has: its stream says it may have missed it, and with none, that it's current", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  actAs(owner);
  await listening();
  /** The page rendered with `during` happening before its first read. */
  const rendered = async (during: () => Promise<void>) => {
    let read!: (params: { project: string }) => void;
    const layout = ProjectLayout({ children: "page", params: new Promise((resolve) => (read = resolve)) } as never);
    await during();
    read({ project: project.slug });
    return opening(project.slug, layout);
  };
  expect(await rendered(async () => {})).toContain(CURRENT);
  expect(await rendered(() => changed(project.id))).toContain(MAY_HAVE_MISSED);
});

test("a change heard after the page has read, before its layout runs (they render side by side), isn't taken for one the page has", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  actAs(owner);
  await listening();
  /** One request: the page reads, `between` happens, then its layout renders. */
  const rendered = (between: () => Promise<void>) =>
    request.run(new Map(), async () => {
      await (await serverCaller()).project.shell({ project: project.slug });
      await between();
      return opening(project.slug, ProjectLayout({ children: "page", params: Promise.resolve({ project: project.slug }) } as never));
    });
  expect(await rendered(async () => {})).toContain(CURRENT);
  expect(await rendered(() => changed(project.id))).toContain(MAY_HAVE_MISSED);
});
