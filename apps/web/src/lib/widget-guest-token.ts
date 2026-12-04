import { READER_LIFETIME_SECONDS } from "@/lib/reader-cookie";

/**
 * A widget guest's token (widgetSession.guest; server/guests.ts), in the panel's own storage (partitioned per embedding
 * site; the customer's page can't read it), and in memory too where storage is blocked. Its own, not Messages' visitor's:
 * that one comes with an email. Forgotten a day before the token expires (a year, as the reader cookie): they're a new
 * guest then.
 */

const PREFIX = "tuti:guest:";
const KEPT_MS = (READER_LIFETIME_SECONDS - 86_400) * 1000;
const memory = new Map<string, string>();
const listeners = new Set<() => void>();

/** The project's guest token, if one's kept and not about to expire. */
export function readGuestToken(projectSlug: string, now = Date.now()): string | null {
  const key = PREFIX + projectSlug;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(key);
  } catch {}
  try {
    const { token, at } = JSON.parse(raw ?? memory.get(key) ?? "null") ?? {};
    return typeof token === "string" && typeof at === "number" && now - at < KEPT_MS ? token : null;
  } catch {
    return null;
  }
}

function writeGuestToken(projectSlug: string, token: string) {
  const key = PREFIX + projectSlug;
  const raw = JSON.stringify({ token, at: Date.now() });
  memory.set(key, raw);
  try {
    window.localStorage.setItem(key, raw);
  } catch {}
  listeners.forEach((listener) => listener());
}

/** Told when a guest token is kept, here or in another tab (its `storage` event), for useSyncExternalStore. */
export function subscribeGuestTokens(listener: () => void): () => void {
  const fromAnotherTab = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(PREFIX)) {
      listener();
    }
  };
  listeners.add(listener);
  window.addEventListener("storage", fromAnotherTab);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", fromAnotherTab);
  };
}

/**
 * The project's guest token: the one kept, else one `mint` makes, kept. Read again once it's made: another tab may have
 * kept one meanwhile, which stays (its guest is the one already acting), and the one made here goes unused. Null when
 * none could be made.
 */
export async function guestTokenFor(projectSlug: string, mint: () => Promise<string | null>): Promise<string | null> {
  const kept = readGuestToken(projectSlug);
  if (kept) {
    return kept;
  }
  const made = await mint();
  const meanwhile = readGuestToken(projectSlug);
  if (meanwhile || !made) {
    return meanwhile;
  }
  writeGuestToken(projectSlug, made);
  return made;
}

/**
 * The guest token a widget call sends: none while someone's signed in, by the customer's page (`token`) or on the portal
 * itself (`portalSignedIn`), so it never reads as a guest while it acts as their account.
 */
export function guestTokenToSend({ token, portalSignedIn, guestToken }: { token: string | null; portalSignedIn: boolean; guestToken: string | null }): string | null {
  return token || portalSignedIn ? null : guestToken;
}
