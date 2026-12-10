import { expect, test } from "vitest";

import { enterInList } from "./list-typing";

/** `text` with the caret at "|", after Enter: the box's value, or null where Enter stays a line break. */
const enter = (text: string) => {
  const at = text.indexOf("|");
  const value = text.replace("|", "");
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
