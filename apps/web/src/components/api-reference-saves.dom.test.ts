// @vitest-environment happy-dom
import { TRPCClientError } from "@trpc/client";
import { act, createElement as h, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const create = vi.fn();
const update = vi.fn();
const sync = vi.fn();
// One client for the page, as the provider's.
const client = { apiReferences: { create: { mutate: create }, update: { mutate: update }, sync: { mutate: sync } } };
const refresh = vi.fn();
const push = vi.fn();
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push }) }));

const { useApiReferenceSaves } = await import("./api-reference-saves");

let saves!: ReturnType<typeof useApiReferenceSaves>;
function Page() {
  const hooked = useApiReferenceSaves("acme");
  useEffect(() => {
    saves = hooked;
  });
  return null;
}

beforeEach(async () => {
  vi.clearAllMocks();
  await act(async () => createRoot(document.body.appendChild(document.createElement("div"))).render(h(Page)));
});
afterEach(() => document.body.replaceChildren());

/** A refusal as /api/trpc answers it: its message, and the field its input check names, if any. */
const refused = (message: string, field?: string) =>
  new TRPCClientError(message, { result: { error: { message, code: -32600, data: { code: "invalid_input", httpStatus: 400, ...(field && { field }) } } } });

test("Add's refusal is shown at the field it's about: the name or the tab when the router names them, else the spec or its address", async () => {
  create.mockRejectedValueOnce(refused("Name is required", "name"));
  expect(await saves.add({ name: " ", spec: "openapi: 3.1.0" })).toEqual({ error: "Name is required", field: "name" });
  create.mockRejectedValueOnce(refused("There's no tab “gone”", "tab"));
  expect(await saves.add({ name: "API", tab: "gone", url: "https://example.com/openapi.json" })).toEqual({ error: "There's no tab “gone”", field: "tab" });
  // A field the dialog has no place for (the check's `url`, say), or none: the spec's own place.
  create.mockRejectedValueOnce(refused("The address answered 404 Not Found."));
  expect(await saves.add({ name: "API", url: "https://example.com/openapi.json" })).toEqual({ error: "The address answered 404 Not Found.", field: "url" });
  create.mockRejectedValueOnce(refused("Pick a file", "github"));
  expect(await saves.add({ name: "API", github: { repoId: 1, path: "openapi.json" } })).toEqual({ error: "Pick a file", field: "github" });
  expect(refresh).not.toHaveBeenCalled();
  create.mockResolvedValueOnce({ slug: "api" });
  expect(await saves.add({ name: "API", spec: "openapi: 3.1.0" })).toEqual({ slug: "api" });
  // Added: the page again (the docs' tree has its row), before the dialog goes to it.
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("Settings saved at a new address go to its Settings there; at the same one, the page is refreshed", async () => {
  update.mockResolvedValueOnce({ slug: "public-api" });
  expect(await saves.saveSettings("api", { newSlug: "public-api" })).toEqual({});
  expect(push).toHaveBeenCalledWith("/app/acme/help-center/references/public-api/settings");
  // Refreshed after the move, at the new address (the old one would send the page to Docs): the docs' tree, which the
  // navigation keeps, has its new name and address.
  expect(push.mock.invocationCallOrder[0]).toBeLessThan(refresh.mock.invocationCallOrder[0]!);
  update.mockResolvedValueOnce({ slug: "api" });
  expect(await saves.saveSettings("api", { name: "API" })).toEqual({});
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(push).toHaveBeenCalledTimes(1);
});

test("a sync that read nothing says why (its failure, or another sync finished first); one that read says what changed", async () => {
  sync.mockResolvedValueOnce({ changes: null, failure: "The address answered 404 Not Found." });
  expect(await saves.syncNow("api")).toEqual({ error: "The address answered 404 Not Found." });
  sync.mockResolvedValueOnce({ changes: null, failure: null });
  expect(await saves.syncNow("api")).toEqual({ error: "Another sync finished first. The page shows what it read." });
  sync.mockResolvedValueOnce({ changes: { added: 2, removed: 0, changed: true }, failure: null });
  expect(await saves.changeUrl("api", "https://example.com/v2.json")).toEqual({ added: 2, removed: 0, changed: true });
  expect(sync).toHaveBeenLastCalledWith({ project: "acme", slug: "api", url: "https://example.com/v2.json" });
});
