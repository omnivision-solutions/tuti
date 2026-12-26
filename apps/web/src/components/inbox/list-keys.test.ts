// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const { actOn, ListKeys, opensNext, pageAhead, refreshAfterAction, refreshOnceStill } = await import("./list-keys");
const { LiveRefresh } = await import("./live-refresh");
const { INBOX_REFRESH_COOKIE } = await import("@/lib/inbox-details");

let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The list as its page renders it: these conversations' rows, and the latest action's refresh it was rendered with. */
const list = (numbers: number[], refreshed: number, { view = "spam", open = 1, more = false }: { view?: Parameters<typeof ListKeys>[0]["view"]; open?: number; more?: boolean } = {}) =>
  h(ListKeys, {
    place: `acme:${view}`,
    view,
    more,
    open,
    none: "/app/acme/inbox?view=spam",
    refreshed,
    "aria-label": "Conversations",
    children: h("ul", null, ...numbers.map((n) => h("li", { key: n }, h("a", { href: `/app/acme/inbox/${n}?view=spam`, "data-row-link": n }, `#${n}`)))),
  });

// tRPC calls run side by side: a refresh asked for before the action (the live one, say) can land after it with the
// list as it was. Seen in CI: the open one stayed open after Not spam took it out of Spam.
test("the open one acted on moves on at its action's refresh, not at an earlier one's that lands after the action", async () => {
  await act(async () => root.render(list([1, 2, 3], 0)));

  const moved = actOn(1, true);
  refreshAfterAction(router);
  moved();
  const refreshed = Number(document.cookie.match(new RegExp(`${INBOX_REFRESH_COOKIE}=(\\d+)`))![1]);
  expect(router.refresh).toHaveBeenCalledOnce();

  // The earlier refresh: still listed, rendered before the action's refresh was asked for.
  await act(async () => root.render(list([1, 2, 3], 0)));
  expect(router.replace).not.toHaveBeenCalled();
  // The action's: gone from the list, the next one down opens.
  await act(async () => root.render(list([2, 3], refreshed)));
  expect(router.replace).toHaveBeenCalledWith(expect.stringMatching(/\/app\/acme\/inbox\/2\?view=spam$/), { scroll: false });
  // On its way there, though the address is still the first's: a reply that fails now is said to be back in #1's box.
  expect(pageAhead()).toBe("/app/acme/inbox/2");
  // Its keys go with it: the next test's list alone hears J.
  await act(async () => root.unmount());
});

test("J pressed, they're on their way to the next one, while the address is still the open one's", async () => {
  await act(async () => root.render(list([1, 2, 3], 0)));
  expect(pageAhead()).toBe(window.location.pathname);
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", cancelable: true })));
  expect(pageAhead()).toBe("/app/acme/inbox/2");
});

// The row's still in the list as it saves: opened on what the action does to the view, not on a refresh that shows it.
test.each([
  { done: "closed", view: "open", open: 2, opens: "/app/acme/inbox/3?view=spam" },
  { done: "closed", view: "ai", open: 2, opens: "/app/acme/inbox/3?view=spam" },
  { done: "snoozed", view: "mine", open: 2, opens: "/app/acme/inbox/3?view=spam" },
  // The last: the first, as ever, unless the list has more than it shows (the one after it isn't known yet).
  { done: "closed", view: "open", open: 3, opens: "/app/acme/inbox/1?view=spam" },
  { done: "closed", view: "open", open: 3, more: true, opens: null },
  // It may stay in the list, or come into it: that's for the refresh to say.
  { done: "closed", view: null, open: 2, opens: null },
  { done: "closed", view: "closed", open: 2, opens: null },
  { done: "closed", view: "spam", open: 2, opens: null },
  { done: "snoozed", view: "snoozed", open: 2, opens: null },
  { done: "snoozed", view: "ai", open: 2, opens: null },
] as const)("$done in $view, #$open of three: the next one opens as it's saved ($opens)", async ({ done, opens, ...at }) => {
  await act(async () => root.render(list([1, 2, 3], 0, at)));
  const next = opensNext(at.open, done);
  expect(next(true)).toBe(opens !== null);
  expect(router.replace.mock.calls.map(([href]) => new URL(href, "http://a").pathname + new URL(href, "http://a").search)).toEqual(opens ? [opens] : []);
});

test("Close as they press J: J's move is the only one", async () => {
  await act(async () => root.render(list([1, 2, 3], 0, { view: "open" })));
  const next = opensNext(1, "closed");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", cancelable: true }));
  expect(router.replace).toHaveBeenCalledOnce();
  expect(next(true)).toBe(false);
  expect(router.replace).toHaveBeenCalledOnce();
});

// Next shows a navigation and a refresh asked for after it together: the save's own live refresh held the next one back.
test("the live refresh waits for the save's answer, and the next conversation to be on the page; one that wasn't saved lets it go", async () => {
  vi.useFakeTimers();
  const stream = new EventTarget();
  vi.stubGlobal("EventSource", function () {
    return Object.assign(stream, { close: () => {} });
  });
  const page = (numbers: number[], open: number) => act(async () => root.render(h("div", null, h(LiveRefresh, { projectSlug: "acme" }), list(numbers, 0, { view: "open", open }))));
  await page([1, 2, 3], 1);
  const change = async () => {
    stream.dispatchEvent(new Event("change"));
    await act(async () => vi.advanceTimersByTime(1_000));
  };
  const next = opensNext(1, "closed");
  await change();
  // Saved: the action's own refresh is the same one. And Snooze pressed before the next one has come.
  await act(async () => void (next(true) && refreshOnceStill(router)));
  await act(async () => void opensNext(1, "snoozed")(true));
  await change();
  expect(router.refresh).not.toHaveBeenCalled();
  await page([2, 3], 2);
  expect(router.refresh).toHaveBeenCalledOnce();
  // With nothing on its way, as ever.
  await change();
  expect(router.refresh).toHaveBeenCalledTimes(2);
  const failed = opensNext(2, "closed");
  await change();
  expect(router.refresh).toHaveBeenCalledTimes(2);
  await act(async () => void failed(false));
  expect(router.refresh).toHaveBeenCalledTimes(3);
});
