// @vitest-environment happy-dom
import { act, createElement as h, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// The tree's move (articles.reorder through tRPC): answered when the test says so.
let answerMove = () => {};
const reorder = vi.fn(() => new Promise<object>((resolve) => (answerMove = () => resolve({}))));
const client = { articles: { reorder: { mutate: reorder } } };
// The article's own actions, still server actions until articles move to tRPC.
const publishArticleChanges = vi.fn(async () => ({}));
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
vi.mock("@/server/docs", () => ({ publishArticleChanges }));
vi.mock("@/server/images", () => ({}));
vi.mock("@/server/rewrite", () => ({}));

const { ArticleChanges } = await import("./docs");
const { useDocsSaves } = await import("./docs-saves");
const { InOrderProvider } = await import("./trpc");

let move!: () => Promise<unknown>;
/** The docs' tree, as far as its moves go. */
function Tree() {
  const saves = useDocsSaves("acme");
  useEffect(() => {
    move = () => saves.moveArticle("inviting-your-team", null, 0);
  });
  return null;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => document.body.replaceChildren());

test("an article's own action (still a server action) waits behind a tree move that hasn't answered: one queue for the docs pages", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(h(InOrderProvider, null, h(Tree), h(ArticleChanges, { projectSlug: "acme", slug: "inviting-your-team", savedAt: "2026-11-28T09:00:00.000Z", saved: "now", diff: null }))),
  );
  // The article moved out of its collection in the tree, its save still on its way.
  let moved!: Promise<unknown>;
  await act(async () => {
    moved = move();
  });
  expect(reorder).toHaveBeenCalledTimes(1);
  // Then its changes published: not sent while the move is unanswered (sent first, it could put the article back).
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Publish changes"]')!.click());
  expect(publishArticleChanges).not.toHaveBeenCalled();
  await act(async () => answerMove());
  await moved;
  await act(async () => {});
  expect(publishArticleChanges).toHaveBeenCalledWith("acme", "inviting-your-team", "2026-11-28T09:00:00.000Z");
  await act(async () => root.unmount());
});
