// @vitest-environment happy-dom
import { TRPCClientError } from "@trpc/client";
import { act, createElement as h, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const restore = vi.fn();
const restoreTakesOut = vi.fn();
const publish = vi.fn();
const remove = vi.fn();
const client = { articles: { restore: { mutate: restore }, restoreTakesOut: { query: restoreTakesOut }, publish: { mutate: publish }, delete: { mutate: remove } } };
// The order the page is refreshed and navigated in.
const navigated: string[] = [];
const refresh = vi.fn(() => navigated.push("refresh"));
const push = vi.fn((to: string) => navigated.push(to));
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push }) }));

const { useArticleSaves } = await import("./article-saves");
const { DocsPublishQueue } = await import("./docs-publish-queue");

let saves!: ReturnType<typeof useArticleSaves>;
function Page() {
  const hooked = useArticleSaves("acme");
  useEffect(() => {
    saves = hooked;
  });
  return null;
}

beforeEach(async () => {
  vi.clearAllMocks();
  navigated.length = 0;
  await act(async () => createRoot(document.body.appendChild(document.createElement("div"))).render(h(Page)));
});
afterEach(() => document.body.replaceChildren());

/** A refusal as /api/trpc answers it: the operation's code (or the router's, in capitals). */
const refused = (message: string, code: string, httpStatus = 409) => new TRPCClientError(message, { result: { error: { message, code: -32600, data: { code, httpStatus } } } });

test("Restore that takes out Autopilot's waiting edits asks first, naming them; none left by then, it's restored as asked", async () => {
  restore.mockRejectedValueOnce(refused("Restoring this version takes out PR #76's edit", "edits_waiting"));
  restoreTakesOut.mockResolvedValueOnce({ message: "Restoring this version takes out PR #76's edit, which waits", edits: ["edit-76"] });
  expect(await saves.restore("appearance", "r1")).toEqual({ confirm: { message: "Restoring this version takes out PR #76's edit, which waits", edits: ["edit-76"] } });
  expect(restoreTakesOut).toHaveBeenCalledWith({ project: "acme", slug: "appearance", revision: "r1" });
  expect(refresh).not.toHaveBeenCalled();
  // Confirmed: those dismissed.
  restore.mockResolvedValueOnce({ slug: "appearance" });
  expect(await saves.restore("appearance", "r1", ["edit-76"])).toEqual({ slug: "appearance" });
  expect(restore).toHaveBeenLastCalledWith({ project: "acme", slug: "appearance", revision: "r1", dismissEdits: ["edit-76"] });
  expect(refresh).toHaveBeenCalledTimes(1);
  // Decided meanwhile: nothing to name, so restored as asked.
  restore.mockRejectedValueOnce(refused("Restoring this version takes out PR #77's edit", "edits_waiting")).mockResolvedValueOnce({ slug: "appearance" });
  restoreTakesOut.mockResolvedValueOnce({ message: null, edits: [] });
  expect(await saves.restore("appearance", "r1")).toEqual({ slug: "appearance" });
  expect(restore).toHaveBeenCalledTimes(4);
});

test("a refusal keeps its code for the publish queue: the operation's (the formatter's data.code), a router's own in lower case, or unreachable", async () => {
  publish.mockRejectedValueOnce(refused("A Tuti AI edit needs review first", "edits_required"));
  expect(await saves.publish("billing")).toEqual({ error: "A Tuti AI edit needs review first", code: "edits_required" });
  publish.mockRejectedValueOnce(refused("Only the project's team can do this", "forbidden", 403));
  expect(await saves.publish("billing")).toEqual({ error: "Only the project's team can do this", code: "forbidden" });
  // One article gone (the operation's not_found) fails alone; the project refused (off the team: the router's own
  // NOT_FOUND) stops the batch, as forbidden.
  publish.mockRejectedValueOnce(refused("There's no article “billing”", "not_found", 404));
  expect(await saves.publish("billing")).toEqual({ error: "There's no article “billing”", code: "not_found" });
  publish.mockRejectedValueOnce(refused("No such project, or it isn't yours", "NOT_FOUND", 404));
  expect(await saves.publish("billing")).toEqual({ error: "No such project, or it isn't yours", code: "forbidden" });
  // Another of the router's own (in capitals): lower case, as the queue's codes are.
  publish.mockRejectedValueOnce(refused("Too many requests", "TOO_MANY_REQUESTS", 429));
  expect(await saves.publish("billing")).toEqual({ error: "Too many requests", code: "too_many_requests" });
  publish.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  expect(await saves.publish("billing")).toEqual({ error: "Couldn't reach the server", code: "unreachable" });
  expect(refresh).not.toHaveBeenCalled();
});

test("Delete opens the docs' home, then refreshes it: the docs' tree, kept by the navigation, loses the article", async () => {
  remove.mockResolvedValueOnce({});
  expect(await saves.delete("billing")).toEqual({});
  expect(navigated).toEqual(["/app/acme/help-center", "refresh"]);
});

test("Publish all publishes one article after the other and refreshes the page once, after the last; not when none went live", async () => {
  const articles = ["first", "second", "third"].map((slug) => ({ slug, title: slug, collection: "Start", saved: "now", published: false, savedAt: "2026-12-26T09:00:00.000Z", reviewRequired: false, revision: `${slug}-r1` }));
  await act(async () => createRoot(document.body.appendChild(document.createElement("div"))).render(h(DocsPublishQueue, { projectSlug: "acme", articles })));
  const publishAll = async () => {
    const button = (within: string) => [...document.querySelectorAll<HTMLButtonElement>(`${within} button`)].find((each) => each.textContent === "Publish all")!;
    await act(async () => button("section").click());
    await act(async () => button('[role="alertdialog"]').click());
  };
  const answers: ((error?: Error) => void)[] = [];
  publish.mockImplementation(() => new Promise((resolve, reject) => answers.push((error) => (error ? reject(error) : resolve({})))));
  await publishAll();
  for (const [i, { slug, revision }] of articles.entries()) {
    expect(publish).toHaveBeenCalledTimes(i + 1);
    expect(publish).toHaveBeenLastCalledWith({ project: "acme", slug, edits: undefined, revision });
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => answers[i]!());
  }
  expect(refresh).toHaveBeenCalledTimes(1);
  await publishAll();
  await act(async () => answers[3]!(refused("Your plan publishes up to 50 articles.", "article_limit", 402)));
  expect(publish).toHaveBeenCalledTimes(4);
  expect(refresh).toHaveBeenCalledTimes(1);
});
