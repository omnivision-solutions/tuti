// @vitest-environment happy-dom
import { act, createElement as h, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// The tree's move (articles.reorder through tRPC): answered when the test says so.
let answerMove = () => {};
const reorder = vi.fn(() => new Promise<object>((resolve) => (answerMove = () => resolve({}))));
// An API reference's sync (apiReferences.sync): never answered here (a slow or dropped read).
const sync = vi.fn(() => new Promise<object>(() => {}));
const client = { articles: { reorder: { mutate: reorder } }, apiReferences: { sync: { mutate: sync } } };
// The article's own actions, still server actions until articles move to tRPC.
const publishArticleChanges = vi.fn(async () => ({}));
const saveArticle = vi.fn(async () => ({}));
const publishArticle = vi.fn(async () => ({}));
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/app/acme/docs/inviting-your-team",
}));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
vi.mock("@/server/docs", () => ({ publishArticle, publishArticleChanges, saveArticle, unpublishArticle: vi.fn(), deleteArticle: vi.fn(), discardArticleChanges: vi.fn() }));
vi.mock("@/server/images", () => ({}));
vi.mock("@/server/rewrite", () => ({}));

const { ArticleActions, ArticleChanges, ArticleEditor, ArticleForm, ArticleSaveButton } = await import("./docs");
const { useDocsSaves } = await import("./docs-saves");
const { useApiReferenceSaves } = await import("./api-reference-saves");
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

test("the editor's Save (still a server action) waits behind a tree move that hasn't answered: it can't put the article back", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const article = { slug: "inviting-your-team", title: "Inviting your team", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Send an invite." }] }] }, published: true, revision: "r1" };
  await act(async () => root.render(h(InOrderProvider, null, h(Tree), h(ArticleEditor, { collections: [] } as never, h(ArticleSaveButton, { label: "Save", filled: true }), h(ArticleForm, { projectSlug: "acme", article, mediaUrls: null } as never)))));
  // The article moved out of its collection in the tree, its save still on its way.
  let moved!: Promise<unknown>;
  await act(async () => {
    moved = move();
  });
  // Then saved in its editor: not sent while the move is unanswered.
  await act(async () => document.querySelector<HTMLButtonElement>("button.docs-article-save")!.click());
  expect(saveArticle).not.toHaveBeenCalled();
  await act(async () => answerMove());
  await moved;
  await act(async () => {});
  expect(saveArticle).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test("Publish (still a server action) waits behind a tree move that hasn't answered too", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(h(InOrderProvider, null, h(Tree), h(ArticleActions, { projectSlug: "acme", slug: "inviting-your-team", title: "Inviting your team", published: false, part: "publish" }))));
  let moved!: Promise<unknown>;
  await act(async () => {
    moved = move();
  });
  // Publish, asked first: confirmed while the move is on its way.
  await act(async () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Publish")!.click());
  await act(async () => [...document.querySelectorAll('[role="alertdialog"] button')].find((button) => button.textContent === "Publish")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(publishArticle).not.toHaveBeenCalled();
  await act(async () => answerMove());
  await moved;
  await act(async () => {});
  expect(publishArticle).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

let syncNow!: () => Promise<unknown>;
/** An API reference's page, as far as its Sync now goes. */
function Reference() {
  const saves = useApiReferenceSaves("acme");
  useEffect(() => {
    syncNow = () => saves.syncNow("public-api");
  });
  return null;
}

test("an API reference's sync that hasn't answered (a slow or dropped read) doesn't hold back the editor's Save: a spec's read has its own queue", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const article = { slug: "inviting-your-team", title: "Inviting your team", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Send an invite." }] }] }, published: true, revision: "r1" };
  await act(async () =>
    root.render(
      h(InOrderProvider, null, h(Reference), h(ArticleEditor, { collections: [] } as never, h(ArticleSaveButton, { label: "Save", filled: true }), h(ArticleForm, { projectSlug: "acme", article, mediaUrls: null } as never))),
    ),
  );
  await act(async () => {
    void syncNow();
  });
  expect(sync).toHaveBeenCalledTimes(1);
  await act(async () => document.querySelector<HTMLButtonElement>("button.docs-article-save")!.click());
  expect(saveArticle).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});
