import { signSlackRequest } from "@tuti/testkit";
import { expect, test } from "vitest";

import { verifySlackRequest } from "./slack";

const SECRET = "test-signing-secret";
const BODY = "payload=%7B%7D";
const NOW = Date.UTC(2026, 11, 4, 12);
const at = (seconds: number) => Math.floor(NOW / 1000) + seconds;

test("a request from Slack is checked against the signing secret and its time", () => {
  const headers = (secret: string, timestamp: number) => new Headers(signSlackRequest(secret, BODY, timestamp));
  expect(verifySlackRequest(SECRET, headers(SECRET, at(-60)), BODY, NOW)).toBe(true);
  // Another secret, a changed body, or older than five minutes (a replay): refused.
  expect(verifySlackRequest(SECRET, headers("another-secret", at(0)), BODY, NOW)).toBe(false);
  expect(verifySlackRequest(SECRET, headers(SECRET, at(0)), `${BODY}&more`, NOW)).toBe(false);
  expect(verifySlackRequest(SECRET, headers(SECRET, at(-6 * 60)), BODY, NOW)).toBe(false);
  expect(verifySlackRequest(SECRET, new Headers(), BODY, NOW)).toBe(false);
});
