// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vitest";

const refresh = vi.fn();
const router = { refresh };
let path = "";
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => path }));

const { LiveRefresh } = await import("./live-refresh");

/** The page's stream (/api/live), whose events the test sends: happy-dom has no EventSource. */
class Stream extends EventTarget {
  static open: Stream;
  constructor() {
    super();
    Stream.open = this;
  }
  close() {}
}

test("someone coming online refreshes only the pages that show it, one opened after too; any other change refreshes every page", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", Stream);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  onTestFinished(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const go = async (to: string) => {
    path = to;
    await act(async () => root.render(h(LiveRefresh, { projectSlug: "acme" })));
  };
  /** How many refreshes the page made since last asked, once the changes sent have had their moment. */
  const refreshes = async (...changes: object[]) => {
    changes.forEach((data) => Stream.open.dispatchEvent(new MessageEvent("change", { data: JSON.stringify(data) })));
    await vi.advanceTimersByTimeAsync(200);
    const { length } = refresh.mock.calls;
    refresh.mockClear();
    return length;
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
