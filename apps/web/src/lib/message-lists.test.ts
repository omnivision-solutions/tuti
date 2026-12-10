import { expect, test } from "vitest";

import { messageParts } from "./message-lists";

test("bullet and numbered lines in a row are lists; the text around keeps its line breaks", () => {
  expect(messageParts("Try these:\n\n- Sign out\n* Clear the cache\n\n2. Open Settings\n3) Pick a plan\nThanks!")).toEqual([
    { text: "Try these:\n\n" },
    { ordered: false, start: 1, items: ["Sign out", "Clear the cache"] },
    { text: "\n" },
    { ordered: true, start: 2, items: ["Open Settings", "Pick a plan"] },
    { text: "Thanks!" },
  ]);
});

test("a bullet list and a numbered one next to each other are two lists", () => {
  expect(messageParts("- a\n- b\n1. c\n2. d")).toEqual([
    { ordered: false, start: 1, items: ["a", "b"] },
    { ordered: true, start: 1, items: ["c", "d"] },
  ]);
});

test("an email's Windows line breaks split lines too", () => {
  expect(messageParts("Steps:\r\n1. a\r\n2. b")).toEqual([{ text: "Steps:\n" }, { ordered: true, start: 1, items: ["a", "b"] }]);
});

test("a lone item, a dash with no space and an empty item stay text", () => {
  for (const text of ["Thanks\n- Sam", "-- \nSam\n--x", "-\n- ", "Plain text"]) {
    expect(messageParts(text)).toEqual([{ text }]);
  }
});
