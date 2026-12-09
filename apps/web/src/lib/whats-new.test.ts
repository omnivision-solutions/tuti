import { expect, test } from "vitest";

import { laterSeen, unreadSlugs } from "./whats-new";

test("the later of two times seen counts; never seen is earlier than any", () => {
  expect(laterSeen(null, null)).toBeNull();
  expect(laterSeen("2026-10-18T10:00:00.000Z", null)).toBe("2026-10-18T10:00:00.000Z");
  expect(laterSeen(null, "2026-10-18T10:00:00.000Z")).toBe("2026-10-18T10:00:00.000Z");
  expect(laterSeen("2026-10-19T00:00:00.000Z", "2026-10-18T10:00:00.000Z")).toBe("2026-10-19T00:00:00.000Z");
  expect(laterSeen("2026-10-18T10:00:00.000Z", "2026-10-19T00:00:00.000Z")).toBe("2026-10-19T00:00:00.000Z");
});

test("unread: published after the time seen (one published at that moment was seen)", () => {
  const fresh = [
    { slug: "dark-mode", at: "2026-10-19T00:00:00.000Z" },
    { slug: "csv-export", at: "2026-10-18T10:00:00.000Z" },
  ];
  expect(unreadSlugs(fresh, null)).toEqual(["dark-mode", "csv-export"]);
  expect(unreadSlugs(fresh, "2026-10-18T10:00:00.000Z")).toEqual(["dark-mode"]);
  expect(unreadSlugs(fresh, "2026-10-19T00:00:00.000Z")).toEqual([]);
});
