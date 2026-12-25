import { expect, test } from "vitest";

import { looksAutomated, noiseReason } from "./email-noise";

const mail = (headers: Record<string, string> = {}, more: { from?: string; subject?: string; nullSender?: boolean } = {}) => ({
  headers: new Map(Object.entries(headers)),
  from: more.from ?? "e2e-sam@example.com",
  subject: more.subject ?? "Help",
  nullSender: more.nullSender ?? false,
});

test("a person's email is a message", () => {
  expect(noiseReason(mail())).toBeNull();
  expect(noiseReason(mail({ "auto-submitted": "no" }))).toBeNull();
  // No-reply senders aren't dropped: a mail provider's forwarding confirmation comes from one, and the team needs it.
  expect(noiseReason(mail({}, { from: "forwarding-noreply@google.com" }))).toBeNull();
});

test.each([
  ["our own mail coming back", mail({ "x-tuti-loop": "acme" }), "loop"],
  ["a bounce from the mailer daemon", mail({}, { from: "MAILER-DAEMON@mx.example.com" }), "bounce"],
  [
    "a delivery report with no return path",
    mail({ "content-type": 'multipart/report; report-type=delivery-status; boundary="x"' }, { nullSender: true }),
    "bounce",
  ],
  ["auto-generated mail", mail({ "auto-submitted": "auto-replied" }), "auto_submitted"],
  ["bulk mail", mail({ precedence: "bulk" }), "precedence"],
  ["list mail", mail({ precedence: "list" }), "precedence"],
  ["an auto-reply header", mail({ "x-autoreply": "yes" }), "auto_reply"],
  ["an Exchange out-of-office", mail({ "x-auto-response-suppress": "All" }, { subject: "Automatic reply: Help" }), "auto_reply"],
  ["no sender", mail({}, { from: "" }), "no_sender"],
])("ignored: %s", (_, email, reason) => {
  expect(noiseReason(email)).toBe(reason);
});

const automated = (headers: Record<string, string> = {}, from = "e2e-sam@example.com", replyTo: string | null = null) => looksAutomated({ headers: new Map(Object.entries(headers)), from, replyTo });

test("a person's email isn't likely automated, nor one whose address only contains a notice word", () => {
  expect(automated()).toBe(false);
  // Amazon SES's Feedback-ID is on every email it sends, a WorkMail user's too.
  expect(automated({ "feedback-id": "1.us-east-1.abc123=:AmazonSES" })).toBe(false);
  expect(automated({}, "e2e-news.desk@example.com")).toBe(false);
  // A mail provider's forwarding confirmation: the team needs to see it as it is.
  expect(automated({}, "forwarding-noreply@google.com")).toBe(false);
});

test.each([
  ["a List-Unsubscribe header", { "list-unsubscribe": "<https://example.com/unsubscribe>" }, undefined],
  ["a List-Id header", { "list-id": "<recaps.example.com>" }, undefined],
  ["a no-reply address", {}, "noreply@example.com"],
  ["a no-reply address with separators and a tag", {}, "Do-Not_Reply+recap@example.com"],
  ["a notifications address", {}, "notifications@example.com"],
  ["a newsletter address", {}, "newsletter@example.com"],
])("likely automated: %s", (_, headers, from) => {
  expect(automated(headers, from)).toBe(true);
});

test("never with a Reply-To at another domain: a form relaying a person", () => {
  expect(automated({ "list-unsubscribe": "<https://forms.example.net/u>" }, "noreply@forms.example.net", "e2e-customer@example.com")).toBe(false);
});

test("a service's own Reply-To, at its From's domain or a subdomain, relays nobody: still automated", () => {
  // GitHub's notices: reply+…@reply.github.com.
  expect(automated({ "list-unsubscribe": "<https://service.example/u>" }, "notifications@service.example", "reply+abc123@reply.service.example")).toBe(true);
  expect(automated({ "list-unsubscribe": "<https://service.example/u>" }, "digest@mail.service.example", "support@service.example")).toBe(true);
});

test("a mailing list's List-Id is automated whatever its Reply-To", () => {
  expect(automated({ "list-id": "<updates.service.example>" }, "e2e-sam@example.com", "e2e-customer@example.org")).toBe(true);
});

test("a Reply-To that's a no-reply address relays nobody: still automated", () => {
  expect(automated({ "list-unsubscribe": "<https://example.com/u>" }, "hello@service.example", "noreply@service.example")).toBe(true);
  expect(automated({}, "alerts@service.example", "do-not-reply+x@service.example")).toBe(true);
  expect(automated({}, "e2e-sam@example.com", "noreply@service.example")).toBe(false);
});
