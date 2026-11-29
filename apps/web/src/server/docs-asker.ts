import { randomUUID } from "node:crypto";

import { cookies } from "next/headers";

import { portalUrl } from "@/lib/hosts";

import { sessionIn } from "./session";

const READER_COOKIE = "tuti_reader";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Who answers: the signed-in user, or else an anonymous reader known by a random id in a
 * first-party cookie (set on their first answer). That's the limit: one answer per reader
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
  if (known && UUID.test(known)) {
    return known;
  }
  const id = randomUUID();
  jar.set(READER_COOKIE, id, {
    httpOnly: true,
    // SameSite=None and Partitioned need Secure (browsers accept it from http://localhost too).
    ...(widget ? { sameSite: "none", secure: true, partitioned: true } : { sameSite: "lax", secure: portalUrl(projectSlug).startsWith("https:") }),
    maxAge: 60 * 60 * 24 * 365,
    path: "/",
  });
  return id;
}
