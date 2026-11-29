import { randomUUID } from "node:crypto";

import { Prisma, prisma } from "@tuti/db";
import { hashInvitationToken } from "@tuti/jobs";
import { expect, test, vi } from "vitest";

import { actAs, callerNow, createProject, signUp } from "@/test/helpers";

/** The placeholder handover in a join, made to fail once with a unique violation of its own (not the team row's). */
const handOver = vi.hoisted(() => ({ fail: false }));
vi.mock("@tuti/jobs", async (importOriginal) => {
  const real = await importOriginal<typeof import("@tuti/jobs")>();
  return {
    ...real,
    handOverPlaceholders: async (...args: Parameters<typeof real.handOverPlaceholders>) => {
      if (handOver.fail) {
        handOver.fail = false;
        throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" });
      }
      return real.handOverPlaceholders(...args);
    },
  };
});

test("a unique violation elsewhere in joining (not the team row's) fails the join: it isn't taken for joining meanwhile", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  // A link invite (no address), sent.
  const token = randomUUID();
  await prisma.invitation.create({ data: { projectId: project.id, tokenHash: hashInvitationToken(token), createdById: owner.id, expiresAt: new Date(Date.now() + 60_000), sentAt: new Date() } });
  const joiner = await signUp("Joiner");
  actAs(joiner);
  handOver.fail = true;
  await expect((await callerNow()).invitations.accept({ token })).rejects.toThrow();
  expect(await prisma.teamMember.count({ where: { projectId: project.id, userId: joiner.id } })).toBe(0);
});
