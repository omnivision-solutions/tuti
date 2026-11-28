// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const update = vi.fn(async () => ({}));
const remove = vi.fn(async () => ({}));
// One client for the page, as the provider's.
const client = { posts: { update: { mutate: update } }, links: { remove: { mutate: remove } } };
const refresh = vi.fn();
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("sonner", () => ({ toast }));

const { MovePostSelect } = await import("./move-post-select");
const { PostLinks } = await import("./post-links");

beforeEach(() => vi.clearAllMocks());
afterEach(() => document.body.replaceChildren());

/** A post's Board and its GitHub links' Remove, as its page and Feedback's pane show them. */
test("a post moved to another board goes to posts.update by its number, and the page refreshes once it's saved", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const boards = [
    { slug: "ideas", name: "Ideas" },
    { slug: "bugs", name: "Bugs" },
  ];
  await act(async () => root.render(h(MovePostSelect, { projectSlug: "acme", number: 12, boardSlug: "ideas", boards })));
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Board"]')!.click());
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === "Bugs")!.click());
  expect(update).toHaveBeenCalledWith({ project: "acme", number: 12, board: "bugs" });
  expect(toast.success).toHaveBeenCalledWith("Moved to Bugs");
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test("a GitHub link removed goes to links.remove with the post's number and the link's id, and the page refreshes once it's saved", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const links = [{ id: "l1", kind: "ISSUE" as const, repo: "acme/app", number: 9, tag: null, url: "https://github.com/acme/app/issues/9", title: null, codeChangeId: null }];
  await act(async () => root.render(h(PostLinks, { projectSlug: "acme", number: 12, links })));
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Remove acme/app#9"]')!.click());
  expect(remove).toHaveBeenCalledWith({ project: "acme", number: 12, id: "l1" });
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});
