// @vitest-environment happy-dom
import { useTheme } from "next-themes";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";

import { ThemeProvider } from "./theme-provider";

// Safari restyles the whole page for every style tag added or removed, so a page's start must add none
// (patches/next-themes.patch).
test("starting on a page that already has its theme adds no style tag; a switch still turns transitions off while it changes", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const html = document.documentElement;
  // As next-themes' own script leaves the page before React starts.
  localStorage.setItem("theme", "light");
  html.className = "h-full light";
  html.style.colorScheme = "light";
  const added: (string | null)[] = [];
  const head = new MutationObserver((records) => added.push(...records.flatMap((record) => [...record.addedNodes].map((node) => node.textContent))));
  head.observe(document.head, { childList: true });
  let setTheme: (theme: string) => void = () => {};
  const Switch = () => {
    ({ setTheme } = useTheme());
    return null;
  };
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(h(ThemeProvider, { attribute: "class", defaultTheme: "system", enableSystem: true, disableTransitionOnChange: true }, h(Switch))));
  expect(added).toEqual([]);
  expect(html.className).toBe("h-full light");

  await act(async () => setTheme("dark"));
  expect(added).toEqual([expect.stringContaining("transition:none!important")]);
  expect(html.className).toBe("h-full dark");
  expect(html.style.colorScheme).toBe("dark");
  head.disconnect();
  await act(async () => root.unmount());
});
