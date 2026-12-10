import { expect, test, vi } from "vitest";

import { widgetShowsOneItem } from "@/lib/widget-messages";

import { announceWide } from "./widget-wide";

test("an item in the panel asks for it wide, narrow as the page or the item goes, and wide again when Back brings the page back", () => {
  const listeners: Record<string, (event?: object) => void> = {};
  const page = {
    parent: { postMessage: vi.fn() },
    addEventListener: (type: string, listener: (event?: object) => void) => void (listeners[type] = listener),
    removeEventListener: vi.fn(),
  };
  const cleanup = announceWide(page as never);
  expect(page.parent.postMessage).toHaveBeenLastCalledWith({ type: "tuti:wide", wide: true }, "*");
  listeners.pagehide!();
  expect(page.parent.postMessage).toHaveBeenLastCalledWith({ type: "tuti:wide", wide: false }, "*");
  listeners.pageshow!({ persisted: true });
  expect(page.parent.postMessage).toHaveBeenLastCalledWith({ type: "tuti:wide", wide: true }, "*");
  page.parent.postMessage.mockClear();
  listeners.pageshow!({ persisted: false });
  expect(page.parent.postMessage).not.toHaveBeenCalled();
  cleanup();
  expect(page.parent.postMessage).toHaveBeenCalledWith({ type: "tuti:wide", wide: false }, "*");
  expect(page.removeEventListener).toHaveBeenCalledWith("pageshow", listeners.pageshow);
});

test("mid-move, the item's coming and going wait for the move to end, the page unloading says narrow at once, and nothing older comes after", async () => {
  const listeners: Record<string, () => void> = {};
  let end = () => {};
  const page = {
    parent: { postMessage: vi.fn() },
    document: { activeViewTransition: { finished: new Promise<void>((resolve) => (end = resolve)) } },
    addEventListener: (type: string, listener: () => void) => void (listeners[type] = listener),
    removeEventListener: vi.fn(),
  };
  const cleanup = announceWide(page as never);
  expect(page.parent.postMessage).not.toHaveBeenCalled();
  listeners.pagehide!();
  expect(page.parent.postMessage).toHaveBeenCalledTimes(1);
  expect(page.parent.postMessage).toHaveBeenLastCalledWith({ type: "tuti:wide", wide: false }, "*");
  // The opening's wide, still waiting for the move, is older than the page going: it isn't sent.
  end();
  await page.document.activeViewTransition.finished;
  expect(page.parent.postMessage).toHaveBeenCalledTimes(1);
  // The item going after its move: narrow, once.
  page.document.activeViewTransition = { finished: Promise.resolve() };
  cleanup();
  await page.document.activeViewTransition.finished;
  expect(page.parent.postMessage).toHaveBeenCalledTimes(2);
  expect(page.parent.postMessage).toHaveBeenLastCalledWith({ type: "tuti:wide", wide: false }, "*");
});

test("one item is an article or API operation in Help, or an update in Updates; a post, a list or a search isn't", () => {
  expect(widgetShowsOneItem("docs", "inviting-your-team", null)).toBe(true);
  expect(widgetShowsOneItem("docs", "billing-api/create-invoice", null)).toBe(true);
  expect(widgetShowsOneItem("whats-new", undefined, "dark-mode-is-here")).toBe(true);
  expect(widgetShowsOneItem("whats-new", undefined, "12")).toBe(true);
  expect(widgetShowsOneItem("docs", "", null)).toBe(false);
  expect(widgetShowsOneItem("docs", null, null)).toBe(false);
  expect(widgetShowsOneItem("whats-new", undefined, "Not a slug!")).toBe(false);
  expect(widgetShowsOneItem("feedback", "inviting-your-team", "12")).toBe(false);
  expect(widgetShowsOneItem(undefined, "inviting-your-team", null)).toBe(false);
});
