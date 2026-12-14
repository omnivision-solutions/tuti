import { expect, test } from "vitest";

import { splitSenderAddress } from "./sender-address";

const domains = ["example.co", "example.com", "acme.org"];

test("a whole address splits once its domain is a verified one; half typed or unverified, it stays as typed", () => {
  expect(splitSenderAddress("hello", domains, false)).toBeNull();
  expect(splitSenderAddress("hello@", domains, false)).toBeNull();
  expect(splitSenderAddress("hello@acme.or", domains, false)).toBeNull();
  expect(splitSenderAddress("hello@acme.org", domains, false)).toEqual({ local: "hello", domain: "acme.org" });
  expect(splitSenderAddress("hello@ACME.org ", domains, false)).toEqual({ local: "hello", domain: "acme.org" });
  expect(splitSenderAddress("hello@elsewhere.example", domains, true)).toBeNull();
});

test("typing a domain another verified one starts with waits for the rest; leaving the field takes it as it is", () => {
  // Typed key by key: example.co is verified, but so is example.com, so the m that may follow isn't lost.
  expect(splitSenderAddress("hello@example.co", domains, false)).toBeNull();
  expect(splitSenderAddress("hello@example.com", domains, false)).toEqual({ local: "hello", domain: "example.com" });
  // Left there: example.co was meant.
  expect(splitSenderAddress("hello@example.co", domains, true)).toEqual({ local: "hello", domain: "example.co" });
});
