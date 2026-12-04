import { expect, test } from "vitest";

import { canReadAgain, fileRefusal } from "./knowledge-sources";

test("Read again: a website once its read is over, a file only when its read failed, nothing while it's read", () => {
  expect(canReadAgain({ kind: "WEBSITE", state: "READY" })).toBe(true);
  expect(canReadAgain({ kind: "WEBSITE", state: "FAILED" })).toBe(true);
  expect(canReadAgain({ kind: "FILE", state: "FAILED" })).toBe(true);
  expect(canReadAgain({ kind: "FILE", state: "READY" })).toBe(false);
  expect(canReadAgain({ kind: "WEBSITE", state: "READING" })).toBe(false);
  expect(canReadAgain({ kind: "FILE", state: "READING" })).toBe(false);
});

test("a picked file is refused before its upload when the sources are full or it's over the size; at the size it's taken", () => {
  const limits = { max: 5, maxBytes: 10 * 1024 * 1024 };
  expect(fileRefusal(limits.maxBytes, { ...limits, count: 4 })).toBeNull();
  expect(fileRefusal(limits.maxBytes + 1, { ...limits, count: 4 })).toBe("Files can be up to 10 MB");
  expect(fileRefusal(1, { ...limits, count: 5 })).toBe("A project can have up to 5 sources. Remove one first.");
});
