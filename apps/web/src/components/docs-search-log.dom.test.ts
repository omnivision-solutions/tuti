// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

const logged = vi.fn(async () => ({}));
// One client, as the app's provider gives every render.
const client = { readerDocs: { logSearch: { mutate: logged } } };
vi.mock("@/components/trpc", () => ({ useTRPCClient: () => client }));

const { DocsSearchLog } = await import("./docs-search-log");

const shown = async (q: string, results: number) => {
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(h(DocsSearchLog, { project: "acme", q, results })));
  return root;
};

test("/help?q='s search is counted from the browser once per visit to its results, with how many the page shows", async () => {
  const first = await shown("billing", 10);
  // Rendered again in place (a refresh), then left and come back to (Back restores the page and mounts it again).
  await act(async () => first.render(h(DocsSearchLog, { project: "acme", q: "billing", results: 10 })));
  await act(async () => first.unmount());
  await shown("billing", 10);
  expect(logged.mock.calls).toEqual([[{ project: "acme", q: "billing", results: 10 }]]);
  // Another search (a new history entry, or another query in this one) is counted.
  window.history.pushState({}, "", "/help?q=billing");
  await shown("billing", 10);
  await shown("quantum flux", 0);
  expect(logged.mock.calls.slice(1)).toEqual([[{ project: "acme", q: "billing", results: 10 }], [{ project: "acme", q: "quantum flux", results: 0 }]]);
});
