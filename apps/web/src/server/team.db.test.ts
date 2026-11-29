import { Prisma, prisma } from "@tuti/db";
import { hashInvitationToken, lockProject } from "@tuti/jobs";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";

import { actAs, addMember, createProject, signUp, type TestUser } from "@/test/helpers";

import { changeTeamRole, leaveProject, removeMember, revokeInvitation } from "@/test/team";

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
let ownerMemberId: string;

beforeEach(async () => {
  owner = await signUp("Owner");
  project = await createProject(owner);
  ownerMemberId = project.team[0]!.id;
});

/**
 * The project's lock waited for past the wait: each transaction is refused as Prisma refuses one that expired (P2028),
 * without running. Returns the options each was asked with (how long it would wait).
 */
function expiredWait() {
  const asked: unknown[] = [];
  const spy = vi.spyOn(prisma, "$transaction").mockImplementation(((_fn: never, options?: object) => {
    asked.push(options);
    return Promise.reject(new Prisma.PrismaClientKnownRequestError("Transaction already closed: the timeout was reached", { code: "P2028", clientVersion: "test" }));
  }) as never);
  onTestFinished(() => spy.mockRestore());
  return () => asked;
}

const roleOf = async (memberId: string) =>
  (await prisma.teamMember.findUnique({ where: { id: memberId }, select: { role: true } }))?.role;

describe("a project keeps at least one owner", () => {
  test("the only owner can't step down or leave", async () => {
    actAs(owner);
    expect(await changeTeamRole(project.slug, ownerMemberId, "ADMIN")).toEqual({
      error: "A project needs at least one owner. Make someone else an owner first.",
    });
    expect(await leaveProject(project.slug)).toEqual({
      error: "You're the only owner. Make someone else an owner before leaving.",
    });
    expect(await roleOf(ownerMemberId)).toBe("OWNER");
  });

  test("with a second owner, an owner can step down or leave", async () => {
    const second = await addMember(project.id, "OWNER");
    actAs(owner);
    expect(await changeTeamRole(project.slug, ownerMemberId, "ADMIN")).toEqual({});
    expect(await roleOf(ownerMemberId)).toBe("ADMIN");

    actAs(second);
    expect(await changeTeamRole(project.slug, ownerMemberId, "OWNER")).toEqual({});
    actAs(owner);
    expect(await leaveProject(project.slug)).toEqual({});
    expect(await roleOf(ownerMemberId)).toBeUndefined();
  });

  // Each decided on what it read before the other changed anything, both would pass and leave no owner.
  const owners = () => prisma.teamMember.count({ where: { projectId: project.id, role: "OWNER" } });
  /** Holds each transaction until both are waiting: each has read whatever it reads before its own. */
  const meetAtTransactions = () => {
    const real = prisma.$transaction.bind(prisma);
    const { promise: met, resolve } = Promise.withResolvers<void>();
    let waiting = 0;
    const spy = vi.spyOn(prisma, "$transaction").mockImplementation((async (...args: Parameters<typeof real>) => {
      if (++waiting === 2) {
        resolve();
      }
      await met;
      return real(...args);
    }) as never);
    onTestFinished(() => spy.mockRestore());
  };

  test("two owners stepped down at once: one is refused, an owner is left", async () => {
    const second = await addMember(project.id, "OWNER");
    actAs(owner);
    meetAtTransactions();
    const results = await Promise.all([changeTeamRole(project.slug, ownerMemberId, "ADMIN"), changeTeamRole(project.slug, second.memberId, "ADMIN")]);
    expect(results.filter((result) => result.error)).toHaveLength(1);
    expect(await owners()).toBe(1);
  });

  test("while something else holds the project past the wait, nothing changes and they're told to try again", async () => {
    const second = await addMember(project.id, "OWNER");
    // It waits a minute for the project's lock; past that, Prisma gives up on the transaction (P2028).
    const waits = expiredWait();
    actAs(owner);
    expect(await changeTeamRole(project.slug, second.memberId, "ADMIN")).toEqual({ error: "Something else is changing this project right now. Try again in a minute." });
    expect(waits()).toEqual([{ timeout: 60_000 }]);
    expect(await roleOf(second.memberId)).toBe("OWNER");
  });

  test("one owner removed while the other steps down: one is refused, an owner is left", async () => {
    const second = await addMember(project.id, "OWNER");
    actAs(owner);
    meetAtTransactions();
    const results = await Promise.all([changeTeamRole(project.slug, ownerMemberId, "ADMIN"), removeMember(project.slug, second.memberId)]);
    expect(results.filter((result) => result.error)).toHaveLength(1);
    expect(await owners()).toBe(1);
  });
});

describe("only owners manage owners", () => {
  test("an admin can't make anyone an owner or touch an owner", async () => {
    const admin = await addMember(project.id, "ADMIN");
    const member = await addMember(project.id, "MEMBER");
    actAs(admin);
    expect(await changeTeamRole(project.slug, member.memberId, "OWNER")).toEqual({
      error: "You don't have permission to make that change",
    });
    expect(await changeTeamRole(project.slug, ownerMemberId, "MEMBER")).toEqual({
      error: "You don't have permission to make that change",
    });
    expect(await removeMember(project.slug, ownerMemberId)).toEqual({
      error: "You don't have permission to remove this team member",
    });
    expect(await roleOf(member.memberId)).toBe("MEMBER");
    expect(await roleOf(ownerMemberId)).toBe("OWNER");
  });

  test("an admin manages admins and members", async () => {
    const admin = await addMember(project.id, "ADMIN");
    const member = await addMember(project.id, "MEMBER");
    actAs(admin);
    expect(await changeTeamRole(project.slug, member.memberId, "ADMIN")).toEqual({});
    expect(await removeMember(project.slug, member.memberId)).toEqual({});
    expect(await roleOf(member.memberId)).toBeUndefined();
  });

  test("a member manages nobody", async () => {
    const member = await addMember(project.id, "MEMBER");
    const other = await addMember(project.id, "MEMBER");
    actAs(member);
    // Refused before it runs: changing the team is for owners and admins.
    expect(await changeTeamRole(project.slug, other.memberId, "ADMIN")).toEqual({ error: "Only project owners and admins can use project settings" });
    expect(await removeMember(project.slug, other.memberId)).toEqual({ error: "Only project owners and admins can use project settings" });
  });
});

test("team members leave with “Leave project”, not by removing themselves", async () => {
  const second = await addMember(project.id, "OWNER");
  actAs(owner);
  expect(await removeMember(project.slug, ownerMemberId)).toEqual({ error: "Use “Leave project” to remove yourself" });
  expect(await roleOf(second.memberId)).toBe("OWNER");
});

test("nobody outside the team can change it", async () => {
  const outsider = await signUp("Outsider");
  await createProject(outsider);
  for (const user of [null, outsider]) {
    actAs(user);
    // Refused before it runs (signed out, or not on this team), whichever the router says.
    expect(await changeTeamRole(project.slug, ownerMemberId, "MEMBER")).toEqual({ error: expect.any(String) });
    expect(await removeMember(project.slug, ownerMemberId)).toEqual({ error: expect.any(String) });
  }
  expect(await roleOf(ownerMemberId)).toBe("OWNER");
});

describe("decided under the project's lock, on what's there once it's had", () => {
  /**
   * Holds the project's lock in a transaction of its own (as an import's page does, or someone leaving and joining again)
   * until let go, doing `before` in it then: a change to the team waits for that lock too, so it's made by its holder.
   */
  async function holdLock(real: typeof prisma.$transaction, before?: (tx: Prisma.TransactionClient) => Promise<unknown>) {
    const locked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const holding = real(async (tx) => {
      await lockProject(tx, project.id);
      locked.resolve();
      await release.promise;
      await before?.(tx);
    }, { timeout: 15_000 });
    await locked.promise;
    return async () => {
      release.resolve();
      await holding;
    };
  }
  /** Until a save is waiting for the project's lock (lockProject's FOR UPDATE), in this file's own database. */
  const waitingForLock = () =>
    vi.waitFor(async () => {
      const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%FROM project WHERE id%FOR UPDATE%'`;
      expect(waiting).toBeGreaterThan(0);
    }, { timeout: 10_000, interval: 50 });
  const pendingInvite = () =>
    prisma.invitation.create({
      data: { projectId: project.id, email: `e2e-${crypto.randomUUID()}@example.com`, role: "MEMBER", tokenHash: hashInvitationToken(crypto.randomUUID()), createdById: owner.id, expiresAt: new Date(Date.now() + 60_000) },
    });
  const revokedAt = async (id: string) => (await prisma.invitation.findUniqueOrThrow({ where: { id }, select: { revokedAt: true } })).revokedAt;

  test("Remove is for the membership it was asked about: one made since (left and invited back meanwhile) stays", async () => {
    const leaver = await addMember(project.id, "MEMBER");
    // They leave and are back, as a new membership, while the Remove waits.
    let back = "";
    const release = await holdLock(prisma.$transaction.bind(prisma), async (tx) => {
      await tx.teamMember.delete({ where: { id: leaver.memberId } });
      back = (await tx.teamMember.create({ data: { projectId: project.id, userId: leaver.id, role: "MEMBER" } })).id;
    });
    actAs(owner);
    const removing = removeMember(project.slug, leaver.memberId);
    await waitingForLock();
    await release();
    expect(await removing).toEqual({ error: "Team member not found" });
    expect(await roleOf(back)).toBe("MEMBER");
  }, 20_000);

  test("Revoke goes by the caller's role once it has the lock: an admin made a member meanwhile revokes nothing", async () => {
    const admin = await addMember(project.id, "ADMIN");
    const invite = await pendingInvite();
    // Made a member while the Revoke waits.
    const release = await holdLock(prisma.$transaction.bind(prisma), (tx) => tx.teamMember.update({ where: { id: admin.memberId }, data: { role: "MEMBER" } }));
    actAs(admin);
    const revoking = revokeInvitation(project.slug, invite.id);
    await waitingForLock();
    await release();
    expect(await revoking).toEqual({ error: expect.any(String) });
    expect(await revokedAt(invite.id)).toBeNull();
  }, 20_000);

  test("Revoke waits for the lock as the team's changes do, and past the wait says to try again", async () => {
    const invite = await pendingInvite();
    const waits = expiredWait();
    actAs(owner);
    expect(await revokeInvitation(project.slug, invite.id)).toEqual({ error: "Something else is changing this project right now. Try again in a minute." });
    expect(waits()).toEqual([{ timeout: 60_000 }]);
    expect(await revokedAt(invite.id)).toBeNull();
  });
});
