// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/app/acme/inbox/1" }));
// conversations.update, held till the test answers it.
const save = vi.hoisted(() => ({}) as { answer: (saved: object) => void; fail: (error: Error) => void });
vi.mock("@/components/trpc", () => ({
  useTRPCClient: () => ({ conversations: { update: { mutate: () => new Promise((answer, fail) => Object.assign(save, { answer, fail })) } } }),
  errorMessage: String,
}));

const { actOn, ListKeys, opensNext, pageAhead, refreshAfterAction } = await import("./list-keys");
const { LiveRefresh } = await import("./live-refresh");
const { CloseButton, SnoozeMenu } = await import("./conversation-controls");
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

test("the last one shown closed, with one more to load: the refresh that brings that one, and so has no more to load, opens it", async () => {
  await act(async () => root.render(list([1, 2, 3], 0, { view: "open", open: 3, more: true })));
  const moved = actOn(3, true);
  expect(opensNext(3, "closed")(true)).toBe(false);
  refreshAfterAction(router);
  moved();
  const refreshed = Number(document.cookie.match(new RegExp(`${INBOX_REFRESH_COOKIE}=(\\d+)`))![1]);
  await act(async () => root.render(list([1, 2, 4], refreshed, { view: "open", open: 3 })));
  expect(router.replace.mock.calls.map(([href]) => new URL(href, "http://a").pathname)).toEqual(["/app/acme/inbox/4"]);
});

test("Close as they press J: J's move is the only one", async () => {
  await act(async () => root.render(list([1, 2, 3], 0, { view: "open" })));
  const next = opensNext(1, "closed");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", cancelable: true }));
  expect(router.replace).toHaveBeenCalledOnce();
  expect(next(true)).toBe(false);
  expect(router.replace).toHaveBeenCalledOnce();
});

/** The list with the open one's Close (or Reopen) and Snooze beside it, and the live refresh: `changed` is a change coming in on it, 200 ms and more ago. */
function inbox() {
  vi.useFakeTimers();
  const stream = new EventTarget();
  vi.stubGlobal("EventSource", function () {
    return Object.assign(stream, { close: () => {} });
  });
  return {
    page: (numbers: number[], open: number, closed = false) =>
      act(async () =>
        root.render(
          h("div", null, h(LiveRefresh, { projectSlug: "acme" }), list(numbers, 0, { view: closed ? "closed" : "open", open }), h(CloseButton, { key: `close ${open}`, projectSlug: "acme", number: open, closed }), h(SnoozeMenu, { key: `snooze ${open}`, projectSlug: "acme", number: open, snoozedUntil: null })),
        ),
      ),
    changed: async () => {
      stream.dispatchEvent(new MessageEvent("change", { data: "{}" }));
      await act(async () => vi.advanceTimersByTime(1_000));
    },
    /** The stream can't open: the page refreshes every 10 seconds instead. */
    blocked: () => stream.dispatchEvent(new Event("error")),
    press: async (name: string) => {
      const button = [...document.querySelectorAll<HTMLElement>("button, [role=menuitem]")].find((button) => button.textContent.trim() === name)!;
      await act(async () => button.click());
    },
  };
}

// Next shows a navigation and a refresh asked for after it together: the save's own live refresh held the next one back.
test.each([["Close"], ["Not snoozed", "In 3 hours"]])("%s: the next one opens as it's saved, and the page refreshes once, when it's there", async (...presses) => {
  const { page, changed, press } = inbox();
  await page([1, 2, 3], 1);
  for (const name of presses) await press(name);
  // A refresh asked for before (opening it marked it read) lands meanwhile.
  await page([1, 2, 3], 1);
  await changed();
  expect(router.refresh).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
  await act(async () => save.answer({}));
  expect(router.replace.mock.calls.map(([href]) => new URL(href, "http://a").pathname)).toEqual(["/app/acme/inbox/2"]);
  // Another pressed before the next one has come.
  await act(async () => void opensNext(1, "snoozed")(true));
  await changed();
  expect(router.refresh).not.toHaveBeenCalled();
  await page([2, 3], 2);
  expect(router.refresh).toHaveBeenCalledOnce();
  // With nothing on its way, and rested, as ever.
  await act(async () => vi.advanceTimersByTime(2_000));
  await changed();
  expect(router.refresh).toHaveBeenCalledTimes(2);
});

test("with the live stream blocked, the refresh every 10 seconds waits for the next one too", async () => {
  const { page, blocked, press } = inbox();
  await page([1, 2, 3], 1);
  blocked();
  await act(async () => vi.advanceTimersByTime(9_000));
  await press("Close");
  await act(async () => vi.advanceTimersByTime(2_000));
  await act(async () => save.answer({}));
  expect(router.refresh).not.toHaveBeenCalled();
  await page([2, 3], 2);
  expect(router.refresh).toHaveBeenCalledOnce();
});

test("a Close whose save hangs doesn't stop the live refresh: not once they've opened another themselves, nor for more than 5 seconds", async () => {
  const { page, changed, press } = inbox();
  await page([1, 2, 3], 1);
  await press("Close");
  const { answer } = save;
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", cancelable: true })));
  await page([1, 2, 3], 2);
  await changed();
  expect(router.refresh).toHaveBeenCalledOnce();
  // Another, and they stay. (While the first hangs, React shows no refresh, so no other is asked for: it's answered.)
  await act(async () => answer({}));
  await act(async () => vi.advanceTimersByTime(2_000));
  router.refresh.mockClear();
  await press("Close");
  await changed();
  expect(router.refresh).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(4_000));
  expect(router.refresh).toHaveBeenCalledOnce();
  // React keeps every transition waiting for it, the next test's too.
  await act(async () => save.answer({}));
});

test("a next one that never comes doesn't stop the live refresh either", async () => {
  const { page, changed, press } = inbox();
  await page([1, 2, 3], 1);
  await press("Close");
  await act(async () => save.answer({}));
  await changed();
  expect(router.refresh).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(4_000));
  expect(router.refresh).toHaveBeenCalledOnce();
});

test("a Close that fails stays, and lets the live refresh go; Reopen refreshes as ever", async () => {
  const { page, changed, press } = inbox();
  await page([1, 2, 3], 1);
  await press("Close");
  await changed();
  expect(router.refresh).not.toHaveBeenCalled();
  await act(async () => save.fail(new Error("offline")));
  expect(router.refresh).toHaveBeenCalledOnce();
  await page([1, 2, 3], 1, true);
  await press("Reopen");
  await act(async () => save.answer({}));
  expect(router.refresh).toHaveBeenCalledTimes(2);
  expect(router.replace).not.toHaveBeenCalled();
});
