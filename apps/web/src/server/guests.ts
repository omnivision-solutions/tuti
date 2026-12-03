import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { lockProject, placeholderEmail } from "@tuti/jobs";
import { log } from "@tuti/shared";
import { headers } from "next/headers";

import { clientHash } from "./email-link-limits";
import { type Actor, OperationError } from "./operations/define";

/**
 * Guests (docs/plan.md, Guest posting and voting): someone not signed in who posts, votes, comments or uploads on a
 * portal or in the widget. Each is a User with `guestProjectId` (no account anyone signs in to, removed with the
 * project), found again by `guestKey`: on the portal the hash of the reader's first-party cookie (lib/reader-cookie.ts,
 * set by proxy.ts as the page loads), in the widget the hash of its visitor token (server/auth/visitor-session.ts), which
 * its storage keeps where a cookie would be third-party. The router's context works out the key (server/trpc/init.ts:
 * projectOf); authorize lets a guest in only where an operation takes guests and the project has them on (guestsOn).
 *
 * Not a "use server" module on purpose: its exports must never be callable from browsers.
 */

/**
 * Whether the project takes guests: no project does yet. Guests come with the hold for approval (GM3), whose migration
 * adds the setting this reads, so no release before the hold can take one. Until then every guest is refused.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- the project whose setting GM3's migration adds
export async function guestsOn(projectId: string): Promise<boolean> {
  return false;
}

export type GuestActionKind = "post" | "vote" | "comment" | "upload";

/** How many of each a guest may do an hour, and everyone from one address (one IPv4 address, or IPv6 /64) together. */
export const GUEST_LIMITS: Record<GuestActionKind, { perGuest: number; perAddress: number }> = {
  post: { perGuest: 5, perAddress: 10 },
  vote: { perGuest: 30, perAddress: 60 },
  comment: { perGuest: 20, perAddress: 40 },
  upload: { perGuest: 10, perAddress: 20 },
};

const LIMITED: Record<GuestActionKind, string> = {
  post: "You've posted a lot in the last hour. Try again later.",
  vote: "You've voted a lot in the last hour. Try again later.",
  comment: "You've commented a lot in the last hour. Try again later.",
  upload: "You've uploaded a lot of images in the last hour. Try again later.",
};

/** The name and email a guest typed, both optional. */
export type GuestDetails = { name?: string; email?: string };

/**
 * The guest an operation's caller is (authorize let them in: a visitor with a guest key, where the project takes
 * guests), made on their first action, with the name and email they typed this time; counted against their hourly
 * limits (GUEST_LIMITS: per guest, and per address where TRUSTED_IP_HEADER gives one), or refused (429).
 */
export async function guestUser(context: { actor: Actor; projectId: string }, kind: GuestActionKind, details: GuestDetails = {}): Promise<string> {
  const { actor, projectId } = context;
  if (actor.kind !== "visitor" || !actor.guest) {
    throw new OperationError(401, "unauthorized", "Sign in to do this");
  }
  const key = actor.guest;
  const typed = { ...(details.name && { name: details.name }), ...(details.email && { guestEmail: details.email }) };
  const client = await clientHash(await headers());
  const since = new Date(Date.now() - 60 * 60 * 1000);
  const guest = await prisma.$transaction(async (tx) => {
    // One at a time per project, so actions at once can't overrun the limits together (nor make the guest twice).
    await lockProject(tx, projectId);
    const [byGuest, byAddress] = await Promise.all([
      tx.guestAction.count({ where: { guest: { guestProjectId: projectId, guestKey: key }, kind, createdAt: { gt: since } } }),
      client ? tx.guestAction.count({ where: { projectId, clientHash: client, kind, createdAt: { gt: since } } }) : 0,
    ]);
    // Refused before they're made: made-up cookies past the address's limit leave nothing behind.
    if (byGuest >= GUEST_LIMITS[kind].perGuest || byAddress >= GUEST_LIMITS[kind].perAddress) {
      return null;
    }
    const made = await tx.user.upsert({
      where: { guestProjectId_guestKey: { guestProjectId: projectId, guestKey: key } },
      create: { id: randomUUID(), name: "Guest", email: placeholderEmail(projectId, key, "guest"), guestProjectId: projectId, guestKey: key, ...typed },
      update: typed,
      select: { id: true },
    });
    await tx.guestAction.create({ data: { projectId, guestId: made.id, kind, clientHash: client } });
    return made;
  });
  const limited = !guest;
  if (limited) {
    throw new OperationError(429, "rate_limited", LIMITED[kind]);
  }
  // Older rows count for nothing now.
  await prisma.guestAction.deleteMany({ where: { createdAt: { lt: since } } }).catch((error: unknown) => log.warn("Clearing old guest actions failed", { error }));
  return guest!.id;
}

/**
 * Marks the guests `key` finds (in every project: the reader's cookie is the browser's, whichever portal set it) for
 * `userId`, who just signed up from that browser, for when its verification link is opened there (handOverGuests).
 */
export async function claimGuests(key: string | undefined, userId: string): Promise<void> {
  if (key) {
    await prisma.user.updateMany({ where: { guestKey: key, guestProjectId: { not: null } }, data: { guestHandOverTo: userId } });
  }
}

/**
 * Hands the guests the browser was (`key`: the reader's cookie, or in `projectId` the widget's visitor token) to
 * `userId`, who just signed in there: their posts, votes, comments and uploads become the account's, then the guest
 * goes. `claimed`: only those the account's sign-up from this browser claimed (claimGuests), for a sign-in by its
 * verification link. Only where the account may act in the project. Never by an address a guest typed: only the same
 * browser moves anything. A failure is logged, never failing the sign-in: the guest stays a guest.
 */
export async function handOverGuests(key: string | undefined, userId: string, { projectId, claimed = false }: { projectId?: string; claimed?: boolean } = {}): Promise<void> {
  if (!key) {
    return;
  }
  try {
    const guests = await prisma.user.findMany({
      where: { guestKey: key, guestProjectId: projectId ?? { not: null }, ...(claimed && { guestHandOverTo: userId }) },
      select: { id: true, guestProjectId: true },
    });
    // Imported here: membership.ts reaches the operations, which import this file.
    const { canActIn } = await import("./membership");
    for (const guest of guests) {
      if (guest.id !== userId && (await canActIn(userId, guest.guestProjectId!))) {
        await handOverGuest(guest.id, userId);
      }
    }
  } catch (error) {
    log.error("Handing a guest's posts and votes over on sign-in failed", { error, userId });
  }
}

async function handOverGuest(from: string, userId: string) {
  // A vote of theirs on a post not locked yet: once more, with it.
  for (let attempt = 0; attempt < 3; attempt++) {
    const done = await prisma.$transaction(
      async (tx) => {
        // The posts they voted for first, then the guest, in the order every writer of a post's votes and comments
        // takes them (votes.set, comments.create, a merge: the post, then the author's row by its foreign key).
        const locked = (
          await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM post WHERE id IN (SELECT "postId" FROM vote WHERE "userId" = ${from}) ORDER BY id FOR NO KEY UPDATE`
        ).map((post) => post.id);
        if ((await tx.$queryRaw<unknown[]>`SELECT 1 FROM "user" WHERE id = ${from} FOR UPDATE`).length === 0) {
          return true;
        }
        const voted = (await tx.vote.findMany({ where: { userId: from }, select: { postId: true } })).map((vote) => vote.postId);
        if (voted.some((id) => !locked.includes(id))) {
          return false;
        }
        await tx.post.updateMany({ where: { authorId: from }, data: { authorId: userId } });
        // A post they both voted for keeps the account's vote, and its count drops by the duplicate.
        await tx.$executeRaw`UPDATE vote SET "userId" = ${userId} WHERE "userId" = ${from} AND NOT EXISTS (SELECT 1 FROM vote mine WHERE mine."postId" = vote."postId" AND mine."userId" = ${userId})`;
        await tx.vote.deleteMany({ where: { userId: from } });
        await tx.$executeRaw`UPDATE post SET "voteCount" = (SELECT count(*) FROM vote WHERE "postId" = post.id) WHERE id = ANY(${voted}::text[])`;
        await tx.comment.updateMany({ where: { authorId: from }, data: { authorId: userId } });
        await tx.media.updateMany({ where: { uploaderId: from }, data: { uploaderId: userId } });
        // What's left of theirs (likes, follows) goes with them.
        await tx.user.delete({ where: { id: from } });
        return true;
      },
      { timeout: 60_000 },
    );
    if (done) {
      return;
    }
  }
}

/** The guest an operation's caller already is (guestUser made them), for what follows an action (an upload's finish); 401 for none. */
export async function knownGuest({ actor, projectId }: { actor: Actor; projectId: string }): Promise<string> {
  const guest =
    actor.kind === "visitor" && actor.guest
      ? await prisma.user.findUnique({ where: { guestProjectId_guestKey: { guestProjectId: projectId, guestKey: actor.guest } }, select: { id: true } })
      : null;
  if (!guest) {
    throw new OperationError(401, "unauthorized", "Sign in to do this");
  }
  return guest.id;
}
