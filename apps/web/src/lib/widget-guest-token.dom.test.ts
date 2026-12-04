// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";

import { subscribeGuestTokens } from "./widget-guest-token";

test("a guest token another tab keeps (its storage event) reaches the panel's subscribers; other keys don't, nor after unsubscribing", () => {
  const listener = vi.fn();
  const unsubscribe = subscribeGuestTokens(listener);
  window.dispatchEvent(new StorageEvent("storage", { key: "tuti:visitor:acme" }));
  expect(listener).not.toHaveBeenCalled();
  window.dispatchEvent(new StorageEvent("storage", { key: "tuti:guest:acme" }));
  expect(listener).toHaveBeenCalledTimes(1);
  // Storage cleared in another tab (no key): kept tokens may be gone.
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  expect(listener).toHaveBeenCalledTimes(2);
  unsubscribe();
  window.dispatchEvent(new StorageEvent("storage", { key: "tuti:guest:acme" }));
  expect(listener).toHaveBeenCalledTimes(2);
});
