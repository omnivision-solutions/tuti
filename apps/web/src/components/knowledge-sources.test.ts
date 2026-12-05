import { expect, test, vi } from "vitest";

import { canReadAgain, fileRefusal, readingKey, refreshWhileReading } from "./knowledge-sources";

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

test("while sources are read the page refreshes every 3 seconds for 80 minutes (a read's usual 50, with room for a queue backlog), restarted when another read starts", () => {
  vi.useFakeTimers();
  try {
    const refresh = vi.fn();
    const stop = refreshWhileReading(refresh);
    vi.advanceTimersByTime(9_000);
    expect(refresh).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(70 * 60_000);
    expect(refresh).toHaveBeenCalledTimes(3 + (70 * 60_000) / 3_000);
    vi.advanceTimersByTime(10 * 60_000);
    const calls = refresh.mock.calls.length;
    vi.advanceTimersByTime(60_000);
    expect(refresh).toHaveBeenCalledTimes(calls);
    stop();

    // Another read starting changes the key (the effect's dependency), which starts a new 80 minutes; one ending, too.
    const a = { id: "a", state: "READING" as const };
    expect(readingKey([a, { id: "b", state: "READY" }])).toBe("a");
    expect(readingKey([a, { id: "b", state: "READING" }])).toBe("a b");
    expect(readingKey([{ id: "a", state: "READY" }])).toBe("");
    const again = refreshWhileReading(refresh);
    vi.advanceTimersByTime(3_000);
    expect(refresh).toHaveBeenCalledTimes(calls + 1);
    again();
  } finally {
    vi.useRealTimers();
  }
});
