// @vitest-environment happy-dom
import { act, createElement as h, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// The tree's move (articles.reorder through tRPC): answered when the test says so.
let answerMove = () => {};
const reorder = vi.fn(() => new Promise<object>((resolve) => (answerMove = () => resolve({}))));
// An API reference's sync (apiReferences.sync): never answered here (a slow or dropped read).
const sync = vi.fn(() => new Promise<object>(() => {}));
// An article's own actions (articles.publish, articles.publishChanges).
const publishChanges = vi.fn(async () => ({}));
const publish = vi.fn(async () => ({}));
// A deleted article's Restore (articles.restore, then what it takes out).
const restore = vi.fn();
const restoreTakesOut = vi.fn();
const client = {
  articles: { reorder: { mutate: reorder }, publish: { mutate: publish }, publishChanges: { mutate: publishChanges }, restore: { mutate: restore }, restoreTakesOut: { query: restoreTakesOut } },
  apiReferences: { sync: { mutate: sync } },
};
// The editor's Save, still a server action.
const saveArticle = vi.fn(async () => ({}));
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/app/acme/docs/inviting-your-team",
}));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
vi.mock("@/server/docs", () => ({ saveArticle }));
vi.mock("@/server/images", () => ({}));
vi.mock("@/server/rewrite", () => ({}));

const { ArticleActions, ArticleChanges, ArticleEditor, ArticleForm, ArticleSaveButton, RestoreDeletedButton } = await import("./docs");
const { TRPCClientError } = await import("@trpc/client");
const { toast } = await import("sonner");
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

test("an article's own action waits behind a tree move that hasn't answered: one queue for the docs pages", async () => {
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
  expect(publishChanges).not.toHaveBeenCalled();
  await act(async () => answerMove());
  await moved;
  await act(async () => {});
  expect(publishChanges).toHaveBeenCalledWith({ project: "acme", slug: "inviting-your-team", savedAt: "2026-11-28T09:00:00.000Z" });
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

test("Publish waits behind a tree move that hasn't answered too", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(h(InOrderProvider, null, h(Tree), h(ArticleActions, { projectSlug: "acme", slug: "inviting-your-team", title: "Inviting your team", published: false, part: "publish" }))));
  let moved!: Promise<unknown>;
  await act(async () => {
    moved = move();
  });
  // Publish, asked first: confirmed while the move is on its way.
  await act(async () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Publish")!.click());
  await act(async () => [...document.querySelectorAll('[role="alertdialog"] button')].find((button) => button.textContent === "Publish")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(publish).not.toHaveBeenCalled();
  await act(async () => answerMove());
  await moved;
  await act(async () => {});
  expect(publish).toHaveBeenCalledTimes(1);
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

test("a deleted article whose restore would take out Autopilot's waiting edits asks first, naming them, then restores dismissing those", async () => {
  const message = "Restoring this version takes out PR #76's edit, which waits in the unpublished changes: it's dismissed if you restore it";
  restore.mockRejectedValueOnce(new TRPCClientError(message, { result: { error: { message, code: -32600, data: { code: "edits_waiting", httpStatus: 409 } } } }));
  restoreTakesOut.mockResolvedValueOnce({ message, edits: ["edit-76"] });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(h(InOrderProvider, null, h(RestoreDeletedButton, { projectSlug: "acme", slug: "appearance", revision: "r1", title: "Appearance" }))));
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Restore “Appearance”"]')!.click());
  const dialog = document.querySelector('[role="alertdialog"]')!;
  expect(dialog.textContent).toContain(message);
  expect(toast.success).not.toHaveBeenCalled();
  restore.mockResolvedValueOnce({ slug: "appearance" });
  await act(async () => [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Restore and dismiss")!.click());
  expect(restore).toHaveBeenLastCalledWith({ project: "acme", slug: "appearance", revision: "r1", dismissEdits: ["edit-76"] });
  expect(toast.success).toHaveBeenCalledWith("Restored “Appearance” as a draft");
  await act(async () => root.unmount());
});
