import { expect, test, vi } from "vitest";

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
