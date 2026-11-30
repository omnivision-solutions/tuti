import { expect, test } from "vitest";

import { composerTranslation, translationTimeout } from "./conversation-translation";

const on = { teamLanguage: "en", translate: true };

test("replies are translated where the project translates, the server has AI, and the customer's language is known and not the team's", () => {
  expect(composerTranslation(on, "de", true)).toEqual({ language: "de", teamLanguage: "en" });
  // Without AI on the server: replies go as written, no preview box.
  expect(composerTranslation(on, "de", false)).toBeUndefined();
  expect(composerTranslation({ ...on, translate: false }, "de", true)).toBeUndefined();
  expect(composerTranslation(on, null, true)).toBeUndefined();
  expect(composerTranslation(on, "en-GB", true)).toBeUndefined();
});

test("a long message gets minutes to translate, not the 30 seconds a short one gets", () => {
  expect(translationTimeout("Hallo, wie geht's?")).toBeLessThan(31_000);
  // The longest message there is (10,000 characters): about 4 minutes.
  expect(translationTimeout("あ".repeat(10_000))).toBe(230_000);
  expect(translationTimeout("a".repeat(100_000))).toBe(300_000);
});
