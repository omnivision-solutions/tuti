import { createHash, randomBytes } from "node:crypto";

import { READER_ID, READER_LIFETIME_SECONDS } from "@/lib/reader-cookie";
import { signValue, verifyValue } from "@/lib/signed";

/**
 * Visitor tokens: a signed-out visitor in the widget's Messages (docs/plan.md, Support inbox).
 * Signed by us, for one project, for 30 days, and kept in the panel's own storage (partitioned
 * per embedding site; the customer's page can't read it). Conversations keep only a hash of the
 * token's id, so a leaked database makes no tokens.
 *
 * Not a "use server" module on purpose: its exports must never be callable from browsers.
 */

const PURPOSE = "visitor";
const GUEST_PURPOSE = "guest";
const TTL_SECONDS = 30 * 24 * 60 * 60;

const hashOf = (id: string) => createHash("sha256").update(id).digest("hex");

/** A new visitor: their token, and the hash conversations keep. */
export function newVisitor(projectId: string, now = Date.now()) {
  const id = randomBytes(18).toString("base64url");
  return { token: signValue(PURPOSE, [projectId, id], TTL_SECONDS, now), hash: hashOf(id) };
}

/** The hash for a visitor token, if it's valid, unexpired and for this project. */
export function visitorHash(projectId: string, token: string, now = Date.now()): string | null {
  const fields = verifyValue(PURPOSE, String(token), now);
  return fields?.length === 2 && fields[0] === projectId && fields[1] ? hashOf(fields[1]) : null;
}

/**
 * A guest's token in the widget (widgetSession.guest; server/guests.ts): signed as a visitor's is, for one project, but for
 * as long as the portal's reader cookie lasts (a year: the guest the cookie is there, the token is in the widget), and for
 * its own purpose: only ever a guest's key, never a visitor in Messages (whose tokens come with an email).
 */
export function newGuestToken(projectId: string, now = Date.now()): string {
  return signValue(GUEST_PURPOSE, [projectId, randomBytes(18).toString("base64url")], READER_LIFETIME_SECONDS, now);
}

/** The guest's key for a guest token (newGuestToken), if it's valid, unexpired and for this project. */
export function guestTokenKey(projectId: string, token: string, now = Date.now()): string | null {
  const fields = verifyValue(GUEST_PURPOSE, String(token), now);
  return fields?.length === 2 && fields[0] === projectId && fields[1] ? hashOf(`guest:${fields[1]}`) : null;
}

/**
 * A guest's key on the portal (server/guests.ts): the hash of the reader's first-party cookie, a random id (READER_ID,
 * lib/reader-cookie.ts); none for anything else. In the widget a guest's key is their visitor token's hash (visitorHash).
 */
export function readerGuestKey(readerId: string | undefined): string | undefined {
  return readerId && READER_ID.test(readerId) ? hashOf(`reader:${readerId}`) : undefined;
}
