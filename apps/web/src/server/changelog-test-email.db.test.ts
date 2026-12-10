import { randomUUID } from "node:crypto";

import { startSesFake } from "@tuti/testkit/ses";
import { afterAll, expect, test } from "vitest";

import { call } from "@/test/call";
import { addMember, createProject, signUp } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";

import { createChangelogEntry, sendChangelogTest } from "./operations/changelog";
import { addChangelogSubscribers } from "./operations/changelog-subscribers";

// The project's own sender asks SES for its tenant.
const ses = await startSesFake();
afterAll(() => ses.close());

test("Send test email: a draft, as subscribers would get it, to the teammate who asks and no one else", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const member = await addMember(project.id, "MEMBER");
  const as = { actor: { kind: "user" as const, userId: member.id }, projectId: project.id };
  const kim = `e2e-${randomUUID()}@example.com`;
  await call(addChangelogSubscribers, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { emails: [kim] });
  const entry = await call(createChangelogEntry, as, { title: "Dark mode", body: "Every screen, at night." });

  await expect(call(sendChangelogTest, as, { number: entry.number })).resolves.toEqual({ to: member.email });

  const email = await mailbox.latestTo(member.email);
  expect(email.subject).toBe(`[Test] ${project.name}: Dark mode`);
  expect(email.text).toContain("Every screen, at night.");
  expect(mailbox.emails.filter((sent) => sent.to.includes(kim) || sent.to.includes(owner.email))).toEqual([]);
});
