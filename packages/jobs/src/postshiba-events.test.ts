import { startPostShibaFake } from "@tuti/testkit/postshiba";
import { startSesFake } from "@tuti/testkit/ses";
import { afterAll, afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";

import { emailEventsReader, emailProvider } from "./email-provider";

/** PostShiba's delivery webhook (docs/plan.md, Email providers, EP8), read through the provider into Tuti's one event shape (EP2). */

const fake = await startPostShibaFake();
afterAll(() => fake.close());
beforeEach(() => {
  for (const [name, value] of Object.entries(fake.env)) {
    vi.stubEnv(name, value);
  }
});
afterEach(() => vi.unstubAllEnvs());

const email = { email: "E2E-Kim@Example.com", "smtp-id": "<reply-1@tuti.email>", sg_message_id: "ps-1@postshiba.test", timestamp: 1_790_000_000, tenant_id: "tuti-projects" };
const reply = { ...email, unique_args: { project: "proj1", email: "reply" } };

test("PostShiba's events, in Tuti's shape: a hard bounce or a refusal, a complaint, a drop for its suppression list, any drop of a changelog copy (by its entry and subscriber); deferrals, unsubscribes, other drops and its test event aren't Tuti's", async () => {
  const { body, headers } = fake.webhook([
    { event: "processed", sg_event_id: "capsule-1", ...reply },
    { event: "delivered", sg_event_id: "capsule-2", ...reply },
    { event: "bounce", type: "bounce", reason: "550 5.1.1 no such user", sg_event_id: "capsule-3", ...reply },
    { event: "bounce", type: "blocked", response: "554 5.7.1 refused", sg_event_id: "capsule-4", ...email, unique_args: { project: "proj2" } },
    { event: "spamreport", sg_event_id: "capsule-5", ...reply },
    { event: "dropped", reason: "suppressed", sg_event_id: "capsule-6", ...reply },
    { event: "deferred", reason: "451 try later", sg_event_id: "capsule-7", ...reply },
    { event: "unsubscribe", sg_event_id: "capsule-8", ...reply },
    { event: "dropped", reason: "firewall", sg_event_id: "capsule-9", ...reply },
    { event: "delivered", sg_event_id: "capsule-10", test: true, ...reply },
    // Sent with the time it went out (its unique args): a bounce or complaint is the email's, not the event's.
    { event: "bounce", type: "bounce", reason: "550 5.1.1 no such user", sg_event_id: "capsule-11", ...reply, unique_args: { project: "proj1", email: "reply", sent: "1789990000000" } },
    { event: "spamreport", sg_event_id: "capsule-12", ...reply, unique_args: { project: "proj1", email: "reply", sent: "1789990000000" } },
    // A bulk send's copy of a changelog entry (EP8), expired.
    { event: "dropped", reason: "expired", sg_event_id: "capsule-13", ...email, unique_args: { project: "proj1", entry: "entry1", subscriber: "sub1" } },
  ]);
  const ids = ["<reply-1@tuti.email>", "<ps-1@postshiba.test>"];
  const base = { messageIds: ids, sentAt: null, projectId: "proj1", reply: true, recipients: [], diagnostic: null, permanent: false };
  expect(await emailProvider().events!(body, headers)).toEqual({
    events: [
      { ...base, id: "capsule-1", type: "sent", sentAt: new Date(1_790_000_000_000) },
      { ...base, id: "capsule-2", type: "delivered" },
      { ...base, id: "capsule-3", type: "bounced", permanent: true, recipients: ["e2e-kim@example.com"], diagnostic: "550 5.1.1 no such user" },
      { ...base, id: "capsule-4", type: "bounced", projectId: "proj2", reply: false, recipients: ["e2e-kim@example.com"], diagnostic: "554 5.7.1 refused" },
      { ...base, id: "capsule-5", type: "complained", recipients: ["e2e-kim@example.com"] },
      { ...base, id: "capsule-6", type: "suppressed", recipients: ["e2e-kim@example.com"], diagnostic: "suppressed" },
      { ...base, id: "capsule-11", type: "bounced", permanent: true, recipients: ["e2e-kim@example.com"], diagnostic: "550 5.1.1 no such user", sentAt: new Date(1_789_990_000_000) },
      { ...base, id: "capsule-12", type: "complained", recipients: ["e2e-kim@example.com"], sentAt: new Date(1_789_990_000_000) },
      { ...base, id: "capsule-13", type: "dropped", reply: false, diagnostic: "expired", changelog: { entryId: "entry1", subscriberId: "sub1" } },
    ],
  });
});

test("PostShiba's webhook: another secret's signature, or one signed too long ago, is refused", async () => {
  const events = [{ event: "delivered", sg_event_id: "capsule-1", ...reply }];
  const forged = fake.webhook(events, { secret: "someone-else" });
  expect(await emailProvider().events!(forged.body, forged.headers)).toEqual({ status: 401, error: "Bad signature" });
  // Each try is signed afresh: one from more than 5 minutes ago (or ahead) is a replay.
  vi.useFakeTimers({ toFake: ["Date"], now: 1_790_000_000_000 });
  try {
    for (const [at, ok] of [[1_790_000_000 - 300, true], [1_790_000_000 - 301, false], [1_790_000_000 + 301, false]] as const) {
      const signedAt = fake.webhook(events, { at });
      expect(await emailProvider().events!(signedAt.body, signedAt.headers)).toEqual(ok ? { events: [expect.objectContaining({ type: "delivered" })] } : { status: 401, error: "Signed too long ago" });
    }
  } finally {
    vi.useRealTimers();
  }
  // Its body changed after signing.
  const signed = fake.webhook(events);
  expect(await emailProvider().events!(signed.body.replace("delivered", "spamreport"), signed.headers)).toEqual({ status: 401, error: "Bad signature" });
});

test("with both providers listed, each one's events are read whichever sends: SES's late ones still count after a change to PostShiba, and the other way round", async () => {
  const ses = await startSesFake();
  onTestFinished(() => ses.close());
  for (const [name, value] of Object.entries(ses.env)) {
    vi.stubEnv(name, value);
  }
  vi.stubEnv("PROJECT_EMAIL_PROVIDERS", "ses,postshiba");
  for (const sender of ["postshiba", "ses"]) {
    vi.stubEnv("PROJECT_EMAIL_SENDER", sender);
    const sns = JSON.stringify(ses.sns("Notification", JSON.stringify({ eventType: "Bounce", mail: { messageId: "x", tags: { project: ["proj1"] } }, bounce: { bounceType: "Permanent", bouncedRecipients: [{ emailAddress: "e2e-kim@example.com" }] } })));
    expect(await emailEventsReader(new Headers())!(sns, new Headers())).toMatchObject({ events: [{ type: "bounced", permanent: true, projectId: "proj1" }] });
    const postShiba = fake.webhook([{ event: "spamreport", sg_event_id: `capsule-${sender}`, ...reply }]);
    expect(await emailEventsReader(postShiba.headers)!(postShiba.body, postShiba.headers)).toMatchObject({ events: [{ type: "complained", projectId: "proj1" }] });
  }
  // With neither listed (plain SMTP), none.
  vi.stubEnv("PROJECT_EMAIL_PROVIDERS", "");
  expect(emailEventsReader(new Headers())).toBeNull();
});
