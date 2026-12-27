// @vitest-environment happy-dom
import { expect, test } from "vitest";

// Safari restyles the whole page for every style tag added, so toasts' styles are in globals.css and Sonner's script
// adds none (patches/sonner.patch).
test("loading the toasts' library adds no style tag to the page", async () => {
  // Only what this adds counts, and from a copy of its own: a file before this one in the same worker may have left a style tag,
  // or loaded Sonner already.
  const styles = () => document.querySelectorAll("style").length;
  const before = styles();
  const { Toaster } = await import(/* @vite-ignore */ `${import.meta.resolve("sonner")}?fresh`);
  expect(Toaster).toBeDefined();
  expect(styles()).toBe(before);
});
