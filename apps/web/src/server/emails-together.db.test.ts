import { prisma } from "@tuti/db";
import { handlers } from "@tuti/jobs";
import { type SmtpFake, startSmtpFake } from "@tuti/testkit/smtp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";

import { createComment, createPost } from "@/server/operations/create";
import { replyToConversation } from "@/server/operations/conversations";
import { updatePost } from "@/server/operations/manage";
import { setVote } from "@/server/operations/more";
import { call } from "@/test/call";
import { createProject, signUp, type TestUser } from "@/test/helpers";
import { postEmail, rawEmail } from "@/test/inbound";

import { mailSubdomain, supportAddress } from "./inbound";

/** The lists emailed one person after another, over Tuti's own SMTP: a few of their emails at once (@tuti/jobs emails-together.ts). */

const DOMAIN = "tuti.email";
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

// The clock the queue goes by, moved on before each test: a refusal has every list go one at a time for a minute.
beforeAll(() => void vi.useFakeTimers({ toFake: ["performance"] }));
afterAll(() => void vi.useRealTimers());

beforeEach(async () => {
  vi.advanceTimersByTime(5 * 60_000);
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", DOMAIN);
  vi.stubEnv("INBOUND_SECRET", "test-inbound-secret");
  owner = await signUp("Owner");
  project = await createProject(owner);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const as = (userId: string) => ({ actor: { kind: "user" as const, userId }, projectId: project.id });

/** A post four people voted for (its author too). */
async function votedFor() {
  const voters = await Promise.all(["Ann", "Bo", "Cy", "Di"].map((name) => signUp(name)));
  await prisma.user.updateMany({ where: { id: { in: voters.map(({ id }) => id) } }, data: { emailVerified: true } });
  const { number } = await call(createPost, as(voters[0]!.id), { board: "feature-requests", title: "Dark mode" });
  for (const { id } of voters.slice(1)) {
    await call(setVote, as(id), { number, voted: true });
  }
  return { number, people: voters.map(({ email }) => email) };
}

describe.each([
  {
    list: "a post's followers, once it moves",
    prepare: async () => {
      const { number, people } = await votedFor();
      return { people, run: () => call(updatePost, as(owner.id), { number, status: "completed" }) };
    },
  },
  {
    list: "a post's voters, about the team's comment",
    prepare: async () => {
      const { number, people } = await votedFor();
      return { people, run: () => call(createComment, as(owner.id), { number, body: "It ships next week.", emailVoters: true }) };
    },
  },
  {
    list: "customers, the team's replies",
    prepare: async () => {
      const address = supportAddress(await mailSubdomain(project.id), DOMAIN);
      const people = ["ann", "bo", "cy", "di"].map((name) => `e2e-${name}-${project.slug}@example.com`);
      for (const [i, from] of people.entries()) {
        await postEmail(rawEmail({ from, to: address, subject: "Invoice missing" }), { recipient: address });
        await call(replyToConversation, as(owner.id), { number: i + 1, body: "Here it is." });
      }
      await prisma.$executeRaw`UPDATE "conversation_message" SET "createdAt" = "createdAt" - interval '2 minutes' WHERE "projectId" = ${project.id}`;
      return { people, run: () => handlers.sendConversationReplies({}, { info: () => {}, warn: () => {} }) };
    },
  },
])("$list", ({ prepare }) => {
  /** Sends the list to a mail server that `holds` each email until that's done: everyone got one. */
  async function sendingTo(holds: (server: SmtpFake) => void | Promise<void>, atMost?: number) {
    const { people, run } = await prepare();
    const server: SmtpFake = await startSmtpFake({ atMost, onEmail: () => holds(server) });
    onTestFinished(() => server.close());
    vi.stubEnv("SMTP_PORT", String(server.port));
    await run();
    expect(server.emails.flatMap((email) => email.to).sort()).toEqual([...people].sort());
  }

  test("the next email starts while the one before is on its way, and each goes once", async () => {
    let arrived = 0;
    let second = () => {};
    const both = new Promise<void>((resolve) => (second = resolve));
    // The first isn't taken until the second is there.
    await sendingTo(() => {
      if (++arrived === 2) second();
      return both;
    });
  });

  // The first is held until another connection was refused.
  test("a mail server that takes one connection at a time still gets every email, once", () =>
    sendingTo((server) => server.turnedAway, 1));
});
