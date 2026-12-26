// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";

const refresh = vi.fn();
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
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", Stream);
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
});

/** How many refreshes the page made since last asked, once what the stream sent has had its moment. */
async function refreshed() {
  await vi.advanceTimersByTimeAsync(200);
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
