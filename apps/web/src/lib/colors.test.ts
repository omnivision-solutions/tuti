import { expect, test } from "vitest";

import { parseHex } from "./colors";

test("a colour typed as hex is read as #rrggbb, #rgb expanded, and anything else isn't a colour", () => {
  expect(parseHex("#2563EB")).toBe("#2563eb");
  expect(parseHex(" 2563eb ")).toBe("#2563eb");
  expect(parseHex("#abc")).toBe("#aabbcc");
  for (const typed of ["", "#", "#25", "#2563", "#2563e", "#2563ebf", "#ggg", "blue"]) {
    expect(parseHex(typed)).toBeNull();
  }
});
