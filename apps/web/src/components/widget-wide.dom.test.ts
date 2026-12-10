// @vitest-environment happy-dom
import { act, createElement as h, startTransition } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

import { WidgetResizing } from "./widget-wide";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("in the floating panel, a click toward an item asks for it wide at once and away from it narrow, the screen arriving meanwhile held till the loader says it's done; not a link opened elsewhere, nor another page", async () => {
  window.name = "tuti-panel";
  history.replaceState(null, "", "/widget?tab=docs&collection=start");
  const told = vi.spyOn(window.parent, "postMessage");
  const wide = () => told.mock.calls.filter(([data]) => (data as { type?: string }).type === "tuti:wide").map(([data]) => (data as { wide: boolean }).wide);
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const screen = (name: string, wide = false) => h("div", null, h(WidgetResizing, { wide }), name);
  await act(async () => root.render(screen("Getting started")));
  // The router takes the click (its own navigation): the page isn't left.
  const router = (event: Event) => event.preventDefault();
  document.addEventListener("click", router);
  const click = (href: string, init: MouseEventInit = {}, attributes: Record<string, string> = {}) => {
    const link = Object.assign(document.createElement("a"), { href });
    for (const [name, value] of Object.entries(attributes)) link.setAttribute(name, value);
    box.append(link);
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init }));
    link.remove();
  };
  const article = "/widget?tab=docs&article=inviting";
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

  // Elsewhere: in a new tab, a modifier held, a download, another page, or a screen as narrow as this one.
  click(article, {}, { target: "_blank" });
  click(article, { metaKey: true });
  click(article, { button: 1 });
  click(article, {}, { download: "" });
  click("/docs/inviting");
  click("https://other.example/widget?tab=docs&article=inviting");
  click("/widget?tab=feedback&post=3");
  expect(wide()).toEqual([]);

  // Into an article: wide, before anything has loaded; the article, arriving before the panel has its size, waits for it.
  click(article);
  expect(wide()).toEqual([true]);
  await act(async () => startTransition(() => root.render(screen("Inviting your team", true))));
  expect(box.textContent).toBe("Getting started");
  await act(async () => window.dispatchEvent(new MessageEvent("message", { source: window.parent, data: { type: "tuti:resized" } })));
  expect(box.textContent).toBe("Inviting your team");
  // Another article: already wide, nothing to say.
  click("/widget?tab=docs&article=billing");
  expect(wide()).toEqual([true]);

  // The browser's Back to the collection: narrow, held 500ms at most for a loader that never says (an older one).
  history.pushState(null, "", "/widget?tab=docs&collection=start");
  window.dispatchEvent(new PopStateEvent("popstate"));
  expect(wide()).toEqual([true, false]);
  await act(async () => startTransition(() => root.render(screen("Getting started"))));
  expect(box.textContent).toBe("Inviting your team");
  await act(async () => vi.advanceTimersByTime(500));
  expect(box.textContent).toBe("Getting started");

  // Into an article again, but a search sent meanwhile takes its place: the results, narrow, put the panel back.
  click(article);
  await act(async () => vi.advanceTimersByTime(500));
  await act(async () => startTransition(() => root.render(screen("Search results"))));
  expect(box.textContent).toBe("Search results");
  expect(wide()).toEqual([true, false, true, false]);
  vi.useRealTimers();

  // An inline panel's page never asks.
  await act(async () => root.unmount());
  window.name = "tuti-inline";
  const inline = createRoot(box);
  await act(async () => inline.render(screen("Getting started")));
  click(article);
  expect(wide()).toEqual([true, false, true, false]);
  await act(async () => inline.unmount());
  // The window as it was, for the files after this one (they share it).
  box.remove();
  document.removeEventListener("click", router);
  told.mockRestore();
  window.name = "";
});
