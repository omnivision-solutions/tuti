// @vitest-environment happy-dom
import { act, createElement as h, useState } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, test } from "vitest";

import { Segmented } from "./segmented";

afterEach(() => document.body.replaceChildren());

const OPTIONS = [
  { value: "chat", label: "Chat" },
  { value: "megaphone", label: "Megaphone" },
] as const;

/** A controlled `Segmented`, its value in React's state (shown in `data-value`) as a settings page keeps it. */
function Icons() {
  const [value, setValue] = useState<string>("chat");
  return h("div", { "data-value": value }, h(Segmented, { name: "icon", "aria-label": "Icon", options: OPTIONS, value, onValueChange: setValue }));
}

const radio = (value: string) => document.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;

test("a controlled choice clicked before the page hydrates counts once it has: React's value is the radio that's checked", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderToString(h(Icons));
  // Clicked before hydration: only the browser sees it.
  radio("megaphone").closest("label")!.click();
  expect(radio("megaphone").checked).toBe(true);
  // Not a choice the browser put back from before a reload or Back (form restoring is off for these radios).
  expect(radio("megaphone").getAttribute("autocomplete")).toBe("off");
  await act(async () => {
    hydrateRoot(container, h(Icons));
  });
  expect(container.firstElementChild!.getAttribute("data-value")).toBe("megaphone");
  expect(radio("megaphone").checked).toBe(true);
  expect(radio("chat").checked).toBe(false);
});

test("a choice clicked before the page hydrates that the page turns down (an upgrade prompt instead) leaves the radios as they were", async () => {
  const asked: string[] = [];
  const Locked = () => h(Segmented, { name: "icon", "aria-label": "Icon", options: OPTIONS, value: "chat", onValueChange: (value: string) => asked.push(value) });
  const container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderToString(h(Locked));
  radio("megaphone").closest("label")!.click();
  await act(async () => {
    hydrateRoot(container, h(Locked));
  });
  expect(asked).toEqual(["megaphone"]);
  expect(radio("chat").checked).toBe(true);
  expect(radio("megaphone").checked).toBe(false);
});
