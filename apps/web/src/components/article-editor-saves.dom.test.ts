// @vitest-environment happy-dom
import { TRPCClientError } from "@trpc/client";
import { act, createElement as h, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const create = vi.fn();
const update = vi.fn();
const client = { articles: { create: { mutate: create }, update: { mutate: update }, version: { query: vi.fn() } } };
// The order the page is navigated and refreshed in.
const navigated: string[] = [];
const refresh = vi.fn(() => navigated.push("refresh"));
const push = vi.fn((to: string) => navigated.push(to));
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push }) }));

const { useArticleEditorSaves } = await import("./article-editor-saves");

let saves!: ReturnType<typeof useArticleEditorSaves>;
function Page() {
  const hooked = useArticleEditorSaves("acme");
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

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};
const saved = (slug: string) => ({ slug, title: "Billing", revision: "r2", merged: false, newVersion: true, changes: null });

test("saved at a new address (a new draft, a renamed one, a slug set in Settings), its page opens, then refreshes: the docs' tree has the new name", async () => {
  create.mockResolvedValueOnce({ slug: "billing" });
  expect(await saves.save(null, form({ title: "Billing", content: JSON.stringify({ type: "doc", content: [] }) }))).toEqual({});
  expect(navigated).toEqual(["/app/acme/docs/billing", "refresh"]);
  navigated.length = 0;
  update.mockResolvedValueOnce(saved("payments"));
  await saves.saveSettings("billing", form({ customSlug: "on", newSlug: "payments" }));
  expect(navigated).toEqual(["/app/acme/docs/payments", "refresh"]);
});

test("saved where it is, the page refreshes; refused, it neither moves nor refreshes", async () => {
  update.mockResolvedValueOnce(saved("billing"));
  expect(await saves.save("billing", form({ title: "Billing" }))).toEqual({ saved: { revision: "r2", merged: false, newVersion: true, title: "Billing" } });
  expect(navigated).toEqual(["refresh"]);
  navigated.length = 0;
  const message = "Title is too short";
  update.mockRejectedValueOnce(new TRPCClientError(message, { result: { error: { message, code: -32600, data: { code: "invalid_input", httpStatus: 400 } } } }));
  expect(await saves.save("billing", form({ title: "B" }))).toEqual({ error: message });
  expect(navigated).toEqual([]);
});
