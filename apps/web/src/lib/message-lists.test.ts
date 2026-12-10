import { expect, test } from "vitest";

import { messageParts } from "./message-lists";

test("bullet and numbered lines in a row are lists, numbers as written; the text around keeps its line breaks", () => {
  expect(messageParts("Try these:\n\n- Sign out\n* Clear the cache\n\n2. Open Settings\n3) Pick a plan\nThanks!")).toEqual([
    { text: "Try these:\n\n" },
    { ordered: false, items: [{ text: "Sign out" }, { text: "Clear the cache" }] },
    { text: "\n" },
    { ordered: true, items: [{ text: "Open Settings", number: 2 }, { text: "Pick a plan", number: 3 }] },
    { text: "Thanks!" },
  ]);
});

test("a bullet list and a numbered one next to each other are two lists", () => {
  expect(messageParts("- a\n- b\n1. c\n3. d")).toEqual([
    { ordered: false, items: [{ text: "a" }, { text: "b" }] },
    { ordered: true, items: [{ text: "c", number: 1 }, { text: "d", number: 3 }] },
  ]);
});

test("an email's Windows line breaks split lines too", () => {
  expect(messageParts("Steps:\r\n1. a\r\n2. b")).toEqual([{ text: "Steps:\n" }, { ordered: true, items: [{ text: "a", number: 1 }, { text: "b", number: 2 }] }]);
});

test("a lone item, a dash with no space and an empty item stay text", () => {
  for (const text of ["Thanks\n- Sam", "-- \nSam\n--x", "-\n- ", "Plain text"]) {
    expect(messageParts(text)).toEqual([{ text }]);
  }
});
