import { type CapturedEmail, type SmtpFake, startSmtpFake } from "@tuti/testkit/smtp";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { deliveredMessageId, renamed, sendEmail } from "./send";

const ses = "0100019a2b3c4d5e-1a2b3c4d-5e6f-4a1b-9c8d-0123456789ab-000000";

test("Amazon SES's Message-ID comes from its answer, in its region's domain; other servers keep ours", () => {
  expect(deliveredMessageId(`250 Ok ${ses}`, "email-smtp.us-east-1.amazonaws.com")).toBe(`<${ses}@email.amazonses.com>`);
  expect(deliveredMessageId(`250 Ok ${ses}`, "email-smtp.eu-west-1.amazonaws.com")).toBe(`<${ses}@eu-west-1.amazonses.com>`);
  expect(deliveredMessageId("250 2.0.0 Ok: queued as 4F1A2B3C", "smtp.example.com")).toBeNull();
  expect(deliveredMessageId("250 Accepted", "smtp.example.com")).toBeNull();
  expect(deliveredMessageId(null)).toBeNull();
});

test("a sender's name for what it's about keeps EMAIL_FROM's address", () => {
  expect(renamed("Tuti <hello@example.com>", "Tuti AI")).toBe('"Tuti AI" <hello@example.com>');
  expect(renamed("hello@example.com", "Tuti Inbox")).toBe('"Tuti Inbox" <hello@example.com>');
});

describe("over SMTP", () => {
  let server: SmtpFake;
  let onEmail: ((email: CapturedEmail) => void | Promise<void>) | undefined;
  beforeEach(async () => {
    onEmail = undefined;
    server = await startSmtpFake({ onEmail: (email) => onEmail?.(email) });
    vi.stubEnv("SMTP_HOST", server.host);
    vi.stubEnv("SMTP_PORT", String(server.port));
    vi.stubEnv("EMAIL_FROM", "Tuti <hello@example.com>");
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await server.close();
  });
  const send = (name: string) => sendEmail({ to: `e2e-${name}@example.com`, subject: name, body: createElement("p", null, name) });
  const got = () => server.emails.map((email) => email.subject);

  test("the next email goes over the connection the last one opened", async () => {
    await send("first");
    await send("second");
    expect(got()).toEqual(["first", "second"]);
    expect(server.connections).toBe(1);
  });

  test("an email over a kept connection found dead goes over another, once", async () => {
    await send("first");
    server.failNextSender("cut");
    await send("second");
    expect(got()).toEqual(["first", "second"]);
    expect(server.connections).toBe(2);
  });

  test("an email the server took before the connection broke is reported failed, never sent again by itself", async () => {
    await send("first");
    onEmail = () => server.cut();
    await expect(send("taken")).rejects.toThrow();
    onEmail = undefined;
    await send("next");
    expect(got()).toEqual(["first", "taken", "next"]);
  });

  test("an email the server won't start over a kept connection is asked again on a new one", async () => {
    await send("first");
    server.failNextSender("refuse");
    await send("second");
    expect(got()).toEqual(["first", "second"]);
    expect(server.connections).toBe(2);
  });

  test("another server or sign-in gets a connection of its own", async () => {
    await send("first");
    vi.stubEnv("SMTP_USERNAME", "someone");
    vi.stubEnv("SMTP_PASSWORD", "e2e-password");
    await send("second");
    expect(server.emails.map((email) => email.login)).toEqual([null, "someone"]);
  });

  test("no email waits for a kept connection: past ten at once each opens its own", async () => {
    let arrived = 0;
    let everyone = () => {};
    const all = new Promise<void>((resolve) => (everyone = resolve));
    // Held till every one of them is there.
    onEmail = () => {
      if (++arrived === 12) everyone();
      return all;
    };
    await Promise.all(Array.from({ length: 12 }, (_, i) => send(`${i}`)));
    expect(new Set(got()).size).toBe(12);
  });
});
