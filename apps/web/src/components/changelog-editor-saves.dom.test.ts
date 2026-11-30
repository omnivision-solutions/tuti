// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { Doc } from "@tuti/content";

// The editor's calls through the router, answered by each test.
const addChanges = vi.fn();
const addPicked = vi.fn();
const remove = vi.fn();
vi.mock("@/components/trpc", async (original) => ({
  ...(await original<object>()),
  useTRPCClient: () => ({ changelog: { addChanges: { query: addChanges }, addPicked: { mutate: addPicked }, delete: { mutate: remove } } }),
}));
const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const { ChangelogEntryActions, ChangelogForm, ChangelogSaving } = await import("./changelog");

/** The changelog editor's saves that read its page again, or leave it, once they land. */

beforeEach(() => {
  vi.clearAllMocks();
  addChanges.mockResolvedValue({
    since: "2026-11-01T00:00:00.000Z",
    pullRequests: [{ repo: "acme/app", number: 12, title: "Add a dark theme", url: "https://github.com/acme/app/pull/12", author: "octocat", mergedAt: "2026-11-20T09:00:00.000Z", forUsers: true }],
    cost: null,
  });
});
// Unmounted, so each editor is destroyed: its bubble menu's 250 ms debounce (a Node timer) would otherwise fire after
// the file's teardown has taken the window away, an unhandled error on a loaded box.
const roots: Root[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  document.body.replaceChildren();
});
/** A root unmounted after the test. */
function mount() {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  return root;
}

const button = (name: string) => [...document.querySelectorAll("button")].find((one) => one.textContent === name || one.getAttribute("aria-label") === name)!;

/** The pull request Add changes adds, as the entry's page lists it once it's saved. */
const SAVED = { repo: "acme/app", number: 12, url: "https://github.com/acme/app/pull/12", title: "Add a dark theme" };

/**
 * The editor with no pull requests, Add changes opened and its one pull request added. The page read again
 * (router.refresh) is the entry as the server has it then: with the pull request where `saved` says it went in.
 */
async function addOne(saved = false) {
  const root = mount();
  const entry = { number: 7, title: "Dark mode", content: { type: "doc", content: [] } as Doc, tags: [], groups: [], posts: [], published: false, cover: null, told: null, announced: false, emailedSubscribers: false, subscribersLeft: 0, subscribersSent: 0 };
  const render = (list: (typeof SAVED)[]) => root.render(h(ChangelogSaving, null, h(ChangelogForm, { projectSlug: "acme", entry, posts: [], mediaUrls: null, pullRequests: { list, canAdd: true, addsTo: null } })));
  router.refresh.mockImplementation(() => render(saved ? [SAVED] : []));
  await act(async () => render([]));
  await act(async () => button("Add changes…").click());
  await act(async () => button("Add 1 pull request").click());
}
const listed = () => [...document.querySelectorAll("section[aria-labelledby='entry-pull-requests'] li")].map((row) => row.textContent);

test("Add changes refused after some went in says both, and reads the page again with them (the form would save the text from before over them)", async () => {
  addPicked.mockResolvedValue({ number: 7, added: 1, refused: "acme/app#13 isn't a merged pull request of this project's" });
  await addOne();
  expect(toast.error).toHaveBeenCalledWith("Added 1 pull request, then: acme/app#13 isn't a merged pull request of this project's");
  expect(router.refresh).toHaveBeenCalledTimes(1);
});

test("Add changes with no answer (the network, a 5xx) still reads the page again: a batch may have gone in, and the list shows it", async () => {
  // Its answer lost after the first batch was saved.
  addPicked.mockRejectedValue(new Error("offline"));
  await addOne(true);
  expect(toast.error).toHaveBeenCalledWith("Couldn't reach Tuti. Try again.");
  expect(router.refresh).toHaveBeenCalledTimes(1);
  expect(listed().some((row) => row?.includes("Add a dark theme"))).toBe(true);
});

test("Delete goes back to the changelog's list once the entry is gone", async () => {
  remove.mockResolvedValue({});
  const root = mount();
  await act(async () =>
    root.render(
      h(ChangelogSaving, null, h(ChangelogEntryActions, { projectSlug: "acme", number: 7, title: "Dark mode", published: false, postCount: 0, emails: 0, canDraftWithAi: false, part: "delete" })),
    ),
  );
  await act(async () => button("Delete").click());
  // The dialog's own Delete, the last one on the page.
  const confirm = [...document.querySelectorAll("button")].filter((one) => one.textContent === "Delete").at(-1)!;
  await act(async () => confirm.click());
  expect(remove).toHaveBeenCalledWith({ project: "acme", number: 7 });
  expect(router.push).toHaveBeenCalledWith("/app/acme/changelog");
  expect(router.refresh).not.toHaveBeenCalled();
});
