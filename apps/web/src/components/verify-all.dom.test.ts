// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const resume = vi.fn();
const client = { verify: { resume: { mutate: resume } } };
const refresh = vi.fn();
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
// One router for the page, as Next's: the same object on every render.
const router = { refresh, push: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
// Its Start (articles.verifyAll, still a server action).
vi.mock("@/server/code-changes", () => ({ verifyAll: vi.fn() }));

const { VerifyAll } = await import("./verify-all");

beforeEach(() => vi.clearAllMocks());
afterEach(() => document.body.replaceChildren());

/** Docs' home's Verify all as a read shows it: `stuck`, and the read's own copy of the latest (a new one each read). */
const props = (stuck: boolean) => ({ projectSlug: "acme", estimate: { articles: 2, credits: null }, latest: { id: "all-1", state: "running" } as never, stuck, unavailable: null });
const open = async (stuck: boolean) => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(h(VerifyAll, props(stuck))));
  await act(async () => {});
  return root;
};

test("Docs' home's read says the Verify all is stuck: it's asked to go on once (verify.resume), and the page read again when it did", async () => {
  resume.mockResolvedValueOnce({ resumed: true });
  const root = await open(true);
  expect(resume).toHaveBeenCalledWith({ project: "acme" });
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test("not stuck, nothing's asked; asked but nothing moved (it went on meanwhile), the page isn't read again", async () => {
  const quiet = await open(false);
  expect(resume).not.toHaveBeenCalled();
  await act(async () => quiet.unmount());
  resume.mockResolvedValueOnce({ resumed: false });
  const root = await open(true);
  expect(refresh).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

test("a resume that failed is asked again with the next read that still says stuck (the dialog's refreshes)", async () => {
  resume.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce({ resumed: true });
  const root = await open(true);
  expect(resume).toHaveBeenCalledTimes(1);
  expect(refresh).not.toHaveBeenCalled();
  // The page read again (a refresh): still stuck.
  await act(async () => root.render(h(VerifyAll, props(true))));
  await act(async () => {});
  expect(resume).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test("an ask superseded by a later read (still stuck) that moved it on still reads the page again: the later one finds nothing to move", async () => {
  let answer!: (value: { resumed: boolean }) => void;
  resume.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve))).mockResolvedValueOnce({ resumed: false });
  const root = await open(true);
  // A later read, still stuck while the first ask is on its way: asked again.
  await act(async () => root.render(h(VerifyAll, props(true))));
  await act(async () => {});
  expect(resume).toHaveBeenCalledTimes(2);
  expect(refresh).not.toHaveBeenCalled();
  // The first ask moved it on.
  await act(async () => answer({ resumed: true }));
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test("an ask that answers after the page has gone (another page, another project) doesn't read that page again", async () => {
  let answer!: (value: { resumed: boolean }) => void;
  resume.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  const root = await open(true);
  await act(async () => root.unmount());
  await act(async () => answer({ resumed: true }));
  expect(refresh).not.toHaveBeenCalled();
});
