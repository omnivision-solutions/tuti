import { expect, test } from "vitest";

import { aiUse, costOf, count, credits, money } from "./usage-format";

test("dollars: cents, four places below a cent, and a sliver said so", () => {
  expect([money(12.345), money(0.0044), money(0.00002), money(0)]).toEqual(["$12.35", "$0.0044", "under $0.0001", "$0.00"]);
});

test("a feature the provider priced none of isn't shown as free", () => {
  expect(costOf({ requests: 2, cost: 0, unpriced: 2 })).toBe("No price");
  expect(costOf({ requests: 3, cost: 0.01, unpriced: 1 })).toBe("$0.01");
  expect(costOf({ requests: 1, cost: 0, unpriced: 0 })).toBe("$0.00");
});

test("credits: whole from 100 up, two places below, and a sliver said so; a debt is negative", () => {
  expect([credits(1234.56), credits(12.345), credits(0.004), credits(0), credits(-3.5)]).toEqual(["1,235", "12.35", "under 0.01", "0", "-3.5"]);
});

test("counts: thousands separated, like 1,250", () => {
  expect([count(1250), count(999), count(0)]).toEqual(["1,250", "999", "0"]);
});

test("Tuti AI's use in a month: its credits without the emails paid with them, website pages counted; its cost with credits off", () => {
  const answers = { feature: "answers", credits: 12 };
  const emails = { feature: "emails", credits: 5 };
  const pages = { feature: "website_pages", credits: 3 };
  expect(aiUse(undefined)).toBeNull();
  expect(aiUse({ requests: 0, unpriced: 0, features: [emails] })).toBeNull();
  expect(aiUse({ requests: 4, unpriced: 0, features: [answers, emails] })).toBe("12 credits");
  expect(aiUse({ requests: 0, unpriced: 0, features: [pages] })).toBe("3 credits");
  expect(aiUse({ requests: 4, unpriced: 0, cost: 1.84, features: [{ feature: "answers" }] })).toBe("$1.84");
  expect(aiUse({ requests: 2, unpriced: 2, cost: 0, features: [{ feature: "answers" }] })).toBe("No price");
  expect(aiUse({ requests: 0, unpriced: 0, cost: 0.02, features: [{ feature: "website_pages" }] })).toBe("$0.02");
  // Website pages' known cost shows even when the provider priced none of the requests.
  expect(aiUse({ requests: 2, unpriced: 2, cost: 0.02, features: [{ feature: "answers" }, { feature: "website_pages" }] })).toBe("$0.02");
});
