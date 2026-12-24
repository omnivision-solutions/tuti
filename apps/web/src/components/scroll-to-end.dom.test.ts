// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";

import { useScrollToEnd } from "./scroll-to-end";

afterEach(() => document.body.replaceChildren());

/** A pane 100px high over content 500px tall, which `grow` makes taller as an image laid out in it does. */
async function pane() {
  const box = document.createElement("div");
  const image = document.createElement("img");
  box.append(image);
  document.body.append(box);
  let [height, top] = [500, 0];
  Object.defineProperties(box, {
    clientHeight: { get: () => 100 },
    scrollHeight: { get: () => height },
    scrollTop: { get: () => top },
    scrollTo: { value: (to: { top: number }) => void (top = Math.min(to.top, height - 100)) },
  });
  const scroller = () => box;
  const Scrolls = () => (useScrollToEnd(1, scroller), null);
  const root = document.createElement("div");
  await act(async () => createRoot(root).render(h(Scrolls)));
  return {
    box,
    grow: () => void (height += 150),
    /** The scroll's event, which comes a frame after it. */
    scrolled: () => box.dispatchEvent(new Event("scroll")),
    loaded: () => image.dispatchEvent(new Event("load")),
  };
}

test("an image laid out before the scroll to the end is heard of is still followed as it loads", async () => {
  const { box, grow, scrolled, loaded } = await pane();
  expect(box.scrollTop).toBe(400);
  grow();
  scrolled();
  loaded();
  expect(box.scrollTop).toBe(550);
});

test("scrolled up since, an image loading leaves them where they are", async () => {
  const { box, grow, scrolled, loaded } = await pane();
  scrolled();
  box.scrollTo({ top: 200 });
  scrolled();
  grow();
  loaded();
  expect(box.scrollTop).toBe(200);
});
