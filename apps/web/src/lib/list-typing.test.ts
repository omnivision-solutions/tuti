import { expect, test } from "vitest";

import { enterInList, pasteOnOwnLines, toggleList } from "./list-typing";

/** `text` with the caret at "|", after Enter: the box's value, or null where Enter stays a line break. */
const enter = (text: string) => {
  const at = text.indexOf("|");
  const value = text.replaceAll("|", "");
  const edit = enterInList(value, at, at);
  return edit && value.slice(0, edit.from) + edit.text + value.slice(edit.to);
};

test("Enter on an item starts the next one: the same bullet, the next number, the item's indent", () => {
  expect(enter("Steps:\n- Sign out|")).toBe("Steps:\n- Sign out\n- ");
  expect(enter("* a|")).toBe("* a\n* ");
  expect(enter("1. Open Reports|")).toBe("1. Open Reports\n2. ");
  expect(enter("9) a|")).toBe("9) a\n10) ");
  expect(enter("  - a|\n  - b")).toBe("  - a\n  - \n  - b");
});

test("Enter on an empty item takes its marker away, ending the list", () => {
  expect(enter("- a\n- |")).toBe("- a\n");
  expect(enter("1. a\n2. |")).toBe("1. a\n");
});

test("elsewhere Enter is a line break: plain text, inside the marker, a dash without a space", () => {
  for (const text of ["Hello|", "-|", "1|. a", "-a|", "2024|"]) {
    expect(enter(text)).toBeNull();
  }
});

/** `text` with the selection between "[" and "]" (or the caret at "|"), after ⌘/Ctrl+Shift+8 (`ordered` false) or 7. */
const toggle = (text: string, ordered: boolean) => {
  const caret = text.indexOf("|");
  const start = caret === -1 ? text.indexOf("[") : caret;
  const value = text.replace(/[|[\]]/g, "");
  const end = caret === -1 ? text.indexOf("]") - 1 : caret;
  const edit = toggleList(value, start, end, ordered);
  return value.slice(0, edit.from) + edit.text + value.slice(edit.to);
};

test("⌘/Ctrl+Shift+8 or 7 makes the lines a list, numbered from 1, or plain again; a blank line in a selection stays", () => {
  expect(toggle("Steps:\n[Sign out\n\n1. Clear the cache]\nThanks", false)).toBe("Steps:\n- Sign out\n\n- Clear the cache\nThanks");
  expect(toggle("[a\n- b\n]c", true)).toBe("1. a\n2. b\nc");
  expect(toggle("|", false)).toBe("- ");
  expect(toggle("|\nhello", false)).toBe("- \nhello");
  expect(toggle("- a\n  - b|", false)).toBe("- a\n  b");
  expect(toggle("[- a\n- b]", false)).toBe("a\nb");
  expect(toggle("[1. a\n2. b]", true)).toBe("a\nb");
});

test("a pasted list goes on lines of its own, apart from the words around the caret", () => {
  expect(pasteOnOwnLines("Try this: ", 10, 10, "- a\n- b")).toEqual({ from: 10, to: 10, text: "\n- a\n- b" });
  expect(pasteOnOwnLines("Try this:\nThanks", 10, 10, "- a")).toEqual({ from: 10, to: 10, text: "- a\n" });
  expect(pasteOnOwnLines("", 0, 0, "- a")).toEqual({ from: 0, to: 0, text: "- a" });
});
