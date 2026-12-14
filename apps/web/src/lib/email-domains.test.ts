import { expect, test } from "vitest";

import { waitingEmailDomains } from "./email-domains";

test("Inbox › Email looks up each domain still waiting for its records, first or not, while the plan has them", () => {
  const domains = [
    { domain: "acme.com", verified: false },
    { domain: "news.acme.com", verified: true },
    { domain: "help.acme.com", verified: false },
  ];
  expect(waitingEmailDomains({ included: true, domains })).toEqual(["acme.com", "help.acme.com"]);
  expect(waitingEmailDomains({ included: false, domains })).toEqual([]);
  expect(waitingEmailDomains(null)).toEqual([]);
});
