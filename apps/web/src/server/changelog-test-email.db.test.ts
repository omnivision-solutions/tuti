import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { billingFile } from "@tuti/testkit";
import { startSesFake } from "@tuti/testkit/ses";
import { afterAll, expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { addMember, createProject, signUp } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";

import { createChangelogEntry, publishChangelogEntry, sendChangelogTest, updateChangelogEntry } from "./operations/changelog";
import { addChangelogSubscribers } from "./operations/changelog-subscribers";

/** The editor's Send test email (changelog.sendTest). */

/** Where the email's "Read the update" button goes; null without one. */
const readUpdate = (html: string) => /<a[^>]*href="([^"]+)"(?:(?!<\/a>)[\s\S])*Read the update/.exec(html)?.[1] ?? null;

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
  // A draft has no page yet (its address comes at its first publish): the button opens the changelog.
  expect(readUpdate(email.html)).toMatch(/\/changelog$/);

  // Published: its own page. Email-only: none (readers have no page for it).
  await call(publishChangelogEntry, as, { number, announce: false });
  await call(sendChangelogTest, as, { number });
  expect(readUpdate((await mailbox.latestTo(member.email)).html)).toMatch(/\/changelog\/dark-mode$/);
  await call(updateChangelogEntry, as, { number, emailOnly: true });
  await call(sendChangelogTest, as, { number });
  expect((await mailbox.latestTo(member.email)).text).not.toContain("Read the update");
});

test("counted as one of the project's emails where plans are sold, given back when it fails; refused while paused, for a sample entry or without a mail server", async () => {
  const { project, member, as, number } = await draft();
  vi.stubEnv("BILLING_CONFIG", billingFile());
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "tuti.email");
  const counted = async () => (await prisma.projectEmailMonth.findMany({ where: { projectId: project.id } })).reduce((sum, month) => sum + month.emails, 0);

  await call(sendChangelogTest, as, { number });
  expect(await counted()).toBe(1);
  mailbox.refuseNext(member.email, { code: 554 });
  await expect(call(sendChangelogTest, as, { number })).rejects.toMatchObject({ status: 502, code: "email_failed" });
  expect(await counted()).toBe(1);

  // A project paused for its bounces or complaints sends no test either, as its other emails.
  await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: new Date() } });
  await expect(call(sendChangelogTest, as, { number })).rejects.toMatchObject({ status: 429, code: "email_held" });
  vi.unstubAllEnvs();

  await prisma.changelogEntry.update({ where: { projectId_number: { projectId: project.id, number } }, data: { sample: true } });
  await expect(call(sendChangelogTest, as, { number })).rejects.toMatchObject({ status: 409, code: "sample_entry" });
  await prisma.changelogEntry.update({ where: { projectId_number: { projectId: project.id, number } }, data: { sample: false } });

  vi.stubEnv("SMTP_HOST", "");
  await expect(call(sendChangelogTest, as, { number })).rejects.toMatchObject({ status: 409, code: "email_off" });
  vi.unstubAllEnvs();
  expect(mailbox.emails.filter((sent) => sent.to.includes(member.email))).toHaveLength(1);
});
