// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";

import { Avatar, AvatarFallback, AvatarImage } from "./avatar";

// The browser loads a lazy picture only near the screen: a page of a hundred people loaded a hundred.
test("a profile picture is the browser's to load when it's near, the initials there until it has and when it fails", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const ada = h(Avatar, null, h(AvatarImage, { src: "https://pictures.test/ada.webp", alt: "Ada" }), h(AvatarFallback, null, "A"));
  // Not in the page as sent: it would load before the page's scripts.
  expect(renderToString(ada)).not.toContain("<img");
  const page = document.createElement("div");
  await act(async () => createRoot(page).render(ada));
  const picture = page.querySelector("img")!;
  const told = (event: string) => act(async () => void picture.dispatchEvent(new Event(event)));
  expect(picture.getAttribute("loading")).toBe("lazy");
  // Screen readers are given one of the two.
  expect([page.textContent, picture.getAttribute("aria-hidden")]).toEqual(["A", "true"]);
  await told("load");
  expect([page.textContent, picture.getAttribute("aria-hidden")]).toEqual(["", null]);
  await told("error");
  expect([page.textContent, picture.getAttribute("aria-hidden")]).toEqual(["A", "true"]);
});
