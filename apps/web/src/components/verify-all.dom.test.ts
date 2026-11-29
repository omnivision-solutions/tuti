// @vitest-environment happy-dom
import { act, createElement as h, Fragment, useState, useTransition } from "react";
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

test("not stuck, nothing's asked; asked but nothing left to move (someone moved it: the read is stale, a cached page after Back), the page is read again once for that read, not again for the same one", async () => {
  const quiet = await open(false);
  expect(resume).not.toHaveBeenCalled();
  await act(async () => quiet.unmount());
  resume.mockResolvedValue({ resumed: false });
  const root = await open(true);
  expect(refresh).toHaveBeenCalledTimes(1);
  // The same stuck read again (the refresh came back with it): asked, but not read again, so it can't loop.
  await act(async () => root.render(h(VerifyAll, props(true))));
  await act(async () => {});
  expect(resume).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledTimes(1);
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
  // The later one found nothing to move: that read is read again once (stale, as far as it knows).
  expect(refresh).toHaveBeenCalledTimes(1);
  // The first ask moved it on: read again too.
  await act(async () => answer({ resumed: true }));
  expect(refresh).toHaveBeenCalledTimes(2);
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

test("the ask is outside any transition: while a slow one is on its way, another transition on the page (a link, the dialog's refresh) still commits", async () => {
  resume.mockImplementationOnce(() => new Promise(() => {}));
  let go!: () => void;
  function Elsewhere() {
    const [text, setText] = useState("before");
    const [, start] = useTransition();
    go = () => start(() => setText("after"));
    return h("p", { id: "elsewhere" }, text);
  }
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(h(Fragment, null, h(VerifyAll, props(true)), h(Elsewhere))));
  expect(resume).toHaveBeenCalledTimes(1);
  await act(async () => go());
  expect(document.getElementById("elsewhere")!.textContent).toBe("after");
  await act(async () => root.unmount());
});
