// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

const { FeedbackKeys } = await import("./feedback-keys");

const props = { order: [3, 2, 1], open: null, base: "/app/acme/feedback" };

afterEach(() => {
  replace.mockClear();
  document.body.replaceChildren();
});

/** A full load: the server's page with its script run, keys pressed by `before` (scripts still loading), then hydrated. */
const load = async (before: (search: HTMLInputElement) => void) => {
  const container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderToString(h(FeedbackKeys, props));
  new Function(container.querySelector("script")!.textContent!)();
  const search = document.body.appendChild(document.createElement("input"));
  before(search);
  const root = createRoot(container);
  await act(async () => root.render(h(FeedbackKeys, props)));
  return root;
};

// (J alone, kept and taken once the page hydrates: the journey "Feedback's search keeps what was typed before the page's
// scripts ran".)
test("J pressed before the page hydrates, then moved on from (typing in a field, a click, a scroll), isn't taken", async () => {
  for (const after of [
    (search: HTMLInputElement) => search.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true })),
    (search: HTMLInputElement) => search.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })),
    (search: HTMLInputElement) => search.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 100 })),
  ]) {
    const root = await load((search) => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }));
      after(search);
    });
    expect(replace).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    document.body.replaceChildren();
  }
});
