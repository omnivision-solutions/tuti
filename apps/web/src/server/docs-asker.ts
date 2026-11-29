import { randomUUID } from "node:crypto";

import { cookies } from "next/headers";

import { portalUrl } from "@/lib/hosts";
import { READER_COOKIE, READER_ID, readerCookieOptions } from "@/lib/reader-cookie";

import { sessionIn } from "./session";


/**
 * Who answers: the signed-in user, or else an anonymous reader known by a random id in a
 * first-party cookie (set by proxy.ts as the page loads; else on their first answer). That's the limit: one answer per reader
 * and article. Clearing cookies gets another; Tuti keeps no IP address to stop that.
 *
 * In the widget (an iframe on the customer's site) a Lax cookie is neither sent nor stored, so
 * there it's `SameSite=None` and partitioned (CHIPS): kept per embedding site, never shared
 * across sites. A browser that refuses even that gets a new id per question, which only the
 * project's hourly limit then counts.
 */
export async function readerId(projectId: string, projectSlug: string, widget = false) {
  const session = await sessionIn(projectId);
  return session ? session.user.id : readerCookieId(projectSlug, widget);
}

/** The anonymous reader's id in its first-party cookie (readerId), set now if they have none. */
export async function readerCookieId(projectSlug: string, widget = false) {
  const jar = await cookies();
  const known = jar.get(READER_COOKIE)?.value;
  if (known && READER_ID.test(known)) {
    return known;
  }
  const id = randomUUID();
  // Set by proxy.ts as the page loads; made here only where it wasn't (a page from before, a call from elsewhere).
  jar.set(READER_COOKIE, id, readerCookieOptions(widget, portalUrl(projectSlug).startsWith("https:")));
  return id;
}
