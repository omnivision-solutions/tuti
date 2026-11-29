// @vitest-environment happy-dom
import { act, createElement as h, startTransition, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

// The translation's save answers at once.
const updateTranslation = vi.fn(async () => ({}));
const created = vi.fn(async () => ({}));
const client = { collections: { updateTranslation: { mutate: updateTranslation }, create: { mutate: created } }, tabs: { create: { mutate: created } } };
// The page's refresh, as Next's: a transition that stays pending until the new page is in (here, until `refreshed()`).
let refreshed = () => {};
const refresh = vi.fn(() => startTransition(() => new Promise<void>((resolve) => (refreshed = resolve))));
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useRouter: () => ({ refresh }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
// The rest of the docs' components (not rendered here).
vi.mock("@/server/docs", () => ({}));
vi.mock("@/server/images", () => ({}));
vi.mock("@/server/rewrite", () => ({}));

const { LabelTranslations } = await import("./label-translations");
const { CollectionDialog, TabDialog } = await import("./docs");

afterEach(() => document.body.replaceChildren());

test("saved, a translation's dialog closes with the page's refresh, not before it: opened again, it reads the saved row", async () => {
  // act() flushing each update, transitions included.
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const german = { language: "de", native: "Deutsch", name: "Bezahlung", description: "", keepUpToDate: false };
  await act(async () => root.render(h(LabelTranslations, { kind: "collection", projectSlug: "acme", slug: "billing", defaultName: "English", translations: [german], ai: true })));
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Edit Deutsch"]')!.click());
  const dialog = () => document.querySelector('[role="dialog"]');
  await act(async () => [...dialog()!.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Save")!.click());
  expect(updateTranslation).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(1);
  // Saved, its refresh still on its way: the dialog is still open (a close straight after the save would be gone by now,
  // and opened again before the refresh, the dialog would read the row from before).
  expect(dialog()).not.toBeNull();
  await act(async () => refreshed());
  await vi.waitFor(() => expect(dialog()).toBeNull());
  await act(async () => root.unmount());
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

const access = { groups: [], levels: {}, inherits: {}, shows: {}, firstTab: null, portal: "https://acme.tuti.example" };
/** A dialog that adds something, open as the page opens it, its `open` held here. */
function Opened({ dialog }: { dialog: "collection" | "tab" }) {
  const [open, setOpen] = useState(true);
  return dialog === "collection"
    ? h(CollectionDialog, { projectSlug: "acme", parents: [], tabs: [], access, open, onOpenChange: setOpen, defaultParent: null } as never)
    : h(TabDialog, { projectSlug: "acme", open, onOpenChange: setOpen, renderTrigger: false });
}

test.each(["collection", "tab"] as const)("a new %s's dialog closes with the page's refresh, not before it", async (kind) => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(h(Opened, { dialog: kind })));
  const dialog = () => document.querySelector('[role="dialog"]');
  const name = dialog()!.querySelector<HTMLInputElement>('input[name="name"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Billing");
  await act(async () => dialog()!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  expect(created).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(1);
  // Saved, its refresh still on its way: still open.
  expect(dialog()).not.toBeNull();
  await act(async () => refreshed());
  await vi.waitFor(() => expect(dialog()).toBeNull());
  await act(async () => root.unmount());
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});
