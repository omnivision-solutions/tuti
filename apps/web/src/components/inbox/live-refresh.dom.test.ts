// @vitest-environment happy-dom
import { act, createElement as h, startTransition, use, useState } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";

const refresh = vi.fn(() => {});
const router = { refresh };
let path = "";
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => path }));

const { LiveRefresh } = await import("./live-refresh");

/** The page's stream (/api/live), whose events the test sends: happy-dom has no EventSource. */
class Stream extends EventTarget {
  static open: Stream;
  constructor(readonly url: string) {
    super();
    Stream.open = this;
  }
  close() {}
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", Stream);
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
});

/** How many refreshes the page made since last asked, once what the stream sent has had its moment, and the page its rest. */
async function refreshed() {
  await act(() => vi.advanceTimersByTimeAsync(2000));
  const { length } = refresh.mock.calls;
  refresh.mockClear();
  return length;
}

test("a page the server just sent isn't refreshed as its stream opens when it missed nothing; it is when it may have, and whenever the stream opens again", async () => {
  /** Opens a page read at "m1": sent by the server, or brought by the router (a link, Back). */
  const page = async (from: "server" | "router") => {
    const [element, container] = [h(LiveRefresh, { projectSlug: "acme", heard: "m1" }), document.body.appendChild(document.createElement("div"))];
    const root = await act(async () => {
      if (from === "server") {
        return hydrateRoot(container, element);
      }
      const made = createRoot(container);
      made.render(element);
      return made;
    });
    onTestFinished(() => act(async () => root.unmount()));
  };
  const opens = (data: object) => Stream.open.dispatchEvent(new MessageEvent("ready", { data: JSON.stringify(data) }));

  await page("server");
  expect(Stream.open.url).toBe("/api/live?project=acme&heard=m1");
  opens({ current: true });
  expect(await refreshed()).toBe(0);
  // Dropped, and open again.
  Stream.open.dispatchEvent(new Event("error"));
  opens({ current: true });
  expect(await refreshed()).toBe(1);

  // Missed something, or a server that can't tell (the previous release's says the same).
  await page("server");
  opens({});
  expect(await refreshed()).toBe(1);

  // Failed at first: open only later.
  await page("server");
  Stream.open.dispatchEvent(new Event("error"));
  opens({ current: true });
  expect(await refreshed()).toBe(1);

  // The router's page may be from before its layout: today's refresh.
  await page("router");
  expect(Stream.open.url).toBe("/api/live?project=acme");
  opens({ current: true });
  expect(await refreshed()).toBe(1);
});

test("someone coming online refreshes only the pages that show it, one opened after too; any other change refreshes every page", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  onTestFinished(() => act(async () => root.unmount()));
  const go = async (to: string) => {
    path = to;
    await act(async () => root.render(h(LiveRefresh, { projectSlug: "acme" })));
  };
  const refreshes = async (...changes: object[]) => {
    changes.forEach((data) => Stream.open.dispatchEvent(new MessageEvent("change", { data: JSON.stringify(data) })));
    return refreshed();
  };

  await go("/app/acme/inbox");
  expect(await refreshes({ online: [4, 12] }, { online: [] })).toBe(0);
  // Opened while they came online, or gone back to: what it shows may be from before.
  await go("/app/acme/inbox/7");
  expect(await refreshes()).toBe(0);
  await go("/app/acme/inbox/12");
  expect(await refreshes()).toBe(1);
  // Refreshed since: not again for the same arrival.
  await go("/app/acme/inbox/4");
  expect(await refreshes()).toBe(0);
  expect(await refreshes({ online: [12] })).toBe(0);
  expect(await refreshes({ online: [4] }, { online: [4] })).toBe(1);
  // The Users list has when each was last seen, whether or not they've written.
  await go("/app/acme/users");
  expect(await refreshes({ online: [] })).toBe(1);
  // A conversation changed, or anything may have.
  await go("/app/acme");
  expect(await refreshes({ conversation: 12 })).toBe(1);
  expect(await refreshes({})).toBe(1);
});

/** A project page open at `at`, its reads (router.refresh) shown once the test answers them, as Next shows them. */
async function openPage(at: string) {
  path = at;
  const answers: (() => Promise<void>)[] = [];
  function Page() {
    const [read, setRead] = useState<Promise<void> | null>(null);
    refresh.mockImplementation(() => {
      const { promise, resolve } = Promise.withResolvers<void>();
      answers.push(() => act(async () => resolve()));
      startTransition(() => setRead(promise));
    });
    if (read) {
      use(read);
    }
    return null;
  }
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render([h(Page, { key: "page" }), h(LiveRefresh, { key: "live", projectSlug: "acme" })]));
  onTestFinished(async () => {
    refresh.mockReset();
    await act(async () => root.unmount());
  });
  const after = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  // The page read anew is on screen.
  const answer = () => answers.shift()!();
  const change = (conversation: number) => Stream.open.dispatchEvent(new MessageEvent("change", { data: JSON.stringify({ conversation }) }));
  return { root, after, answer, change, reads: () => refresh.mock.calls.length };
}

test("a change after a quiet spell refreshes at once; those during the refresh and its rest make one more, as the rest ends", async () => {
  const { after, answer, change, reads } = await openPage("/app/acme/inbox");
  change(1);
  await after(200);
  expect(reads()).toBe(1);
  // The server takes 3 seconds: the page rests as long, from when it's shown.
  await after(1000);
  change(2);
  change(3);
  await after(2000);
  expect(reads()).toBe(1);
  await answer();
  change(4);
  await after(2999);
  expect(reads()).toBe(1);
  await after(1);
  expect(reads()).toBe(2);
  // One as that refresh begins isn't in it, maybe. A quick one: 2 seconds.
  change(5);
  await answer();
  await after(1999);
  expect(reads()).toBe(2);
  await after(1);
  expect(reads()).toBe(3);
  await answer();
  // Nothing missed: nothing more. One just as the rest ends, or any time after, is as after a quiet spell.
  await after(2000);
  change(6);
  await after(200);
  expect(reads()).toBe(4);
  await answer();
  await after(60_000);
  expect(reads()).toBe(4);
});

test("however slow the server, one refresh at a time, and a rest of 10 seconds at most; one never answered isn't waited for past a minute", async () => {
  const { after, answer, change, reads } = await openPage("/app/acme/inbox/12");
  change(12);
  await after(200);
  await after(30_000);
  // The open conversation's too: a second refresh would keep the first from being shown.
  change(12);
  change(7);
  await after(10_000);
  expect(reads()).toBe(1);
  await answer();
  await after(0);
  expect(reads()).toBe(2);
  await after(30_000);
  await answer();
  change(7);
  await after(9999);
  expect(reads()).toBe(2);
  await after(1);
  expect(reads()).toBe(3);
  change(7);
  await after(59_999);
  expect(reads()).toBe(3);
  await after(1);
  expect(reads()).toBe(4);
  // Nor is it forgotten with no change since: what it was to show was never seen.
  await after(59_999);
  expect(reads()).toBe(4);
  await after(201);
  expect(reads()).toBe(5);
});

test("the open conversation's own change doesn't wait for the rest; another's does", async () => {
  const { after, answer, change, reads } = await openPage("/app/acme/inbox/12");
  change(12);
  await after(200);
  await answer();
  change(7);
  await after(200);
  expect(reads()).toBe(1);
  change(12);
  await after(0);
  expect(reads()).toBe(2);
  await answer();
  change(12);
  await after(200);
  expect(reads()).toBe(3);
});

test("a stream open again refreshes at once, whatever became of the refresh before", async () => {
  const { after, change, reads } = await openPage("/app/acme/inbox");
  change(1);
  await after(200);
  Stream.open.dispatchEvent(new Event("error"));
  Stream.open.dispatchEvent(new MessageEvent("ready", { data: "{}" }));
  await after(200);
  expect(reads()).toBe(2);
});

test("a hidden tab refreshes at most every 10 seconds, its open conversation's changes too, and as it's seen again if it missed a change", async () => {
  const { after, answer, change, reads } = await openPage("/app/acme/inbox/2");
  let state = "hidden";
  const visibility = vi.spyOn(document, "visibilityState", "get").mockImplementation(() => state as DocumentVisibilityState);
  onTestFinished(() => visibility.mockRestore());
  const show = (to: "hidden" | "visible") => {
    state = to;
    document.dispatchEvent(new Event("visibilitychange"));
  };
  change(1);
  await after(200);
  await answer();
  change(2);
  await after(9999);
  expect(reads()).toBe(1);
  await after(1);
  expect(reads()).toBe(2);
  await answer();
  change(3);
  await after(1000);
  show("visible");
  await after(200);
  expect(reads()).toBe(3);
  await answer();
  show("hidden");
  show("visible");
  await after(60_000);
  expect(reads()).toBe(3);
  // Hidden while it rests: from then on, the longer rest.
  change(1);
  await after(200);
  await answer();
  change(1);
  show("hidden");
  await after(9999);
  expect(reads()).toBe(4);
  await after(1);
  expect(reads()).toBe(5);
});

test("a page left while it rests isn't refreshed for what it missed", async () => {
  const { root, after, answer, change, reads } = await openPage("/app/acme/inbox");
  change(1);
  await after(200);
  await answer();
  change(2);
  await act(async () => root.render(null));
  await after(60_000);
  expect(reads()).toBe(1);
});
