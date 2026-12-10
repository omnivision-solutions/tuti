import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { billingFile } from "@tuti/testkit";
import { startSesFake } from "@tuti/testkit/ses";
import { afterAll, expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { addMember, createProject, signUp } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";

import { createChangelogEntry, sendChangelogTest } from "./operations/changelog";
import { addChangelogSubscribers } from "./operations/changelog-subscribers";

/** The editor's Send test email (changelog.sendTest). */

// The project's own sender asks SES for its tenant.
const ses = await startSesFake();
afterAll(() => ses.close());

async function draft() {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const member = await addMember(project.id, "MEMBER");
  const as = { actor: { kind: "user" as const, userId: member.id }, projectId: project.id };
  const entry = await call(createChangelogEntry, as, { title: "Dark mode", body: "Every screen, at night." });
  return { owner, project, member, as, number: entry.number };
}

test("a draft, as subscribers would get it, to the teammate who asks and no one else", async () => {
  const { owner, project, member, as, number } = await draft();
  const kim = `e2e-${randomUUID()}@example.com`;
  await call(addChangelogSubscribers, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { emails: [kim] });

  await expect(call(sendChangelogTest, as, { number })).resolves.toEqual({ to: member.email });

  const email = await mailbox.latestTo(member.email);
  expect(email.subject).toBe(`[Test] ${project.name}: Dark mode`);
  expect(email.text).toContain("Every screen, at night.");
  expect(mailbox.emails.filter((sent) => sent.to.includes(kim) || sent.to.includes(owner.email))).toEqual([]);
});

test("refused where it can't arrive: the send failing, the project's email paused, or no mail server", async () => {
  const { project, member, as, number } = await draft();

  mailbox.refuseNext(member.email, { code: 554 });
  await expect(call(sendChangelogTest, as, { number })).rejects.toMatchObject({ status: 502, code: "email_failed" });

  // A project paused for its bounces or complaints sends no test either (where plans are sold, as its other emails).
  vi.stubEnv("BILLING_CONFIG", billingFile());
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "tuti.email");
  await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: new Date() } });
  await expect(call(sendChangelogTest, as, { number })).rejects.toMatchObject({ status: 429, code: "email_held" });
  vi.unstubAllEnvs();

  vi.stubEnv("SMTP_HOST", "");
  await expect(call(sendChangelogTest, as, { number })).rejects.toMatchObject({ status: 409, code: "email_off" });
  vi.unstubAllEnvs();
  expect(mailbox.emails.filter((sent) => sent.to.includes(member.email))).toEqual([]);
});
