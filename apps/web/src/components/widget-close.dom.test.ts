// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { WidgetClose } from "./widget-close";

test("Escape closes the panel while React is still hydrating its page, which stops a key press bound for a part it hasn't hydrated", () => {
  // The script in the panel's page, as the server sends it, run on this window; its listeners are taken off after.
  const html = renderToStaticMarkup(createElement(WidgetClose, { inline: false }));
  const script = new DOMParser().parseFromString(html, "text/html").querySelector("script")!.textContent!;
  const added = vi.spyOn(window, "addEventListener");
  new Function(script)();
  const listeners = added.mock.calls;
  added.mockRestore();
  // React's listener on the document (Next hydrates the document), for an event bound for a part it hasn't hydrated yet.
  const react = (event: Event) => event.stopPropagation();
  document.addEventListener("keydown", react, true);
  const posted = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  try {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    vi.runAllTimers();
    expect(posted).toHaveBeenCalledWith("tuti:close", "*");
  } finally {
    vi.useRealTimers();
    posted.mockRestore();
    document.removeEventListener("keydown", react, true);
    for (const [type, listener, options] of listeners) window.removeEventListener(type, listener, options);
  }
});
