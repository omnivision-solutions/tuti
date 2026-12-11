// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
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

test("a second Close over the page's own (the assistant's) leaves the loader to the page's: coming and going, it says nothing, and brings no script of its own", async () => {
  const posted = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  try {
    await act(async () => root.render(createElement(WidgetClose, { inline: false, over: true })));
    // The page's script closes the panel on a click on it too.
    expect(box.querySelector("button[data-widget-close]")).not.toBeNull();
    expect(box.querySelector("script")).toBeNull();
    await act(async () => root.unmount());
    expect(posted).not.toHaveBeenCalled();
  } finally {
    posted.mockRestore();
    box.remove();
  }
});
