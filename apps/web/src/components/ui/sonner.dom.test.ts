// @vitest-environment happy-dom
import { expect, test } from "vitest";

// Safari restyles the whole page for every style tag added, so toasts' styles are in globals.css and Sonner's script
// adds none (patches/sonner.patch).
test("loading the toasts' library adds no style tag to the page", async () => {
  // A copy of its own: a file before this one in the same worker may have loaded Sonner already.
  const { Toaster } = await import(/* @vite-ignore */ `${import.meta.resolve("sonner")}?fresh`);
  expect(Toaster).toBeDefined();
  expect(document.querySelectorAll("style")).toHaveLength(0);
});
