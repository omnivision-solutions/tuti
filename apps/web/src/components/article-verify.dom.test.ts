// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const settle = vi.fn(async () => ({ running: true }));
const client = { articles: { settleVerifications: { mutate: settle } } };
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }), usePathname: () => "/app/acme/docs/billing", useSearchParams: () => new URLSearchParams("verify") }));
// Verify's own button (articles.verify, still a server action).
vi.mock("@/server/code-changes", () => ({ verifyArticle: vi.fn() }));

const { ArticleVerify } = await import("./article-verify");
const { VERIFY_POLL_MS } = await import("./verify-poll");

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

/** A run as the panel gets it (docs.article's), in `state`. */
const run = (id: string, state: "running" | "done") => ({
  id,
  state,
  reason: "",
  repo: "acme/app",
  commit: "c0ffee1234567",
  revision: null,
  counts: { current: 0, outdated: 0, unclear: 0 },
  statements: [],
  fix: null,
  startedBy: "Olive Owner",
  startedReason: "",
  createdAt: new Date().toISOString(),
  finishedAt: null,
});

const open = async (runs: ReturnType<typeof run>[], stale = false) => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(h(ArticleVerify, { projectSlug: "acme", article: { id: "a1", slug: "billing", title: "Billing" }, runs: runs as never, stale, summaries: {}, unavailable: null, provider: "OpenAI" })),
  );
  await act(async () => vi.advanceTimersByTimeAsync(VERIFY_POLL_MS));
  return root;
};

test("while its latest run goes, the panel asks (articles.settleVerifications): what settles a run whose job died", async () => {
  const root = await open([run("r2", "running"), run("r1", "done")]);
  expect(settle).toHaveBeenCalledWith({ project: "acme", slug: "billing" });
  await act(async () => root.unmount());
});

test("its latest run read as failed but stored as running (its job died: stale), the panel asks once more, which settles it", async () => {
  const root = await open([run("r2", "done"), run("r1", "done")].map((r, i) => (i === 0 ? { ...r, state: "failed" as never } : r)), true);
  expect(settle).toHaveBeenCalledWith({ project: "acme", slug: "billing" });
  await act(async () => root.unmount());
});

test("its latest run over (an earlier one still marked going doesn't count), the panel asks nothing", async () => {
  const root = await open([run("r2", "done"), run("r1", "running")]);
  expect(settle).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

test("the latest run's state is in a polite status, there before it changes: \"Checking…\" turning into what it found is announced", async () => {
  const root = await open([run("r1", "running")]);
  const status = document.querySelector('[role="status"]')!;
  expect(status.textContent).toBe("Checking…");
  await act(async () =>
    root.render(h(ArticleVerify, { projectSlug: "acme", article: { id: "a1", slug: "billing", title: "Billing" }, runs: [run("r1", "done")] as never, stale: false, summaries: {}, unavailable: null, provider: "OpenAI" })),
  );
  // The same element, its text changed: what a screen reader reads out.
  expect(document.querySelector('[role="status"]')).toBe(status);
  expect(status.textContent).toBe("Checked");
  await act(async () => root.unmount());
});
