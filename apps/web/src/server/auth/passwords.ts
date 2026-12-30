import { APIError } from "better-auth/api";
import { hashPassword, verifyPassword } from "better-auth/crypto";

/**
 * Better Auth's own password functions, two at a time. Each is slow on purpose (scrypt: tens of milliseconds and 32 MB)
 * and holds one of Node's four threads, which also compress every answer and resize pictures: with all four on passwords,
 * a page's answer, compressed in about a hundred pieces, waits behind them a hundred times.
 *
 * The rest wait here, first come first served. Per process, not per server: route handlers (/api/auth, /api/trpc) share
 * one copy of this module, and nothing else sets or checks a password.
 */
const AT_ONCE = 2;
/**
 * How many may wait, and for how long, before the answer is "try again": about what one processor gets through in the 30
 * seconds, well before a browser or a proxy gives up.
 */
const MAX_WAITING = 200;
const MAX_WAIT_MS = 30_000;

export const PASSWORDS_BUSY = "PASSWORDS_BUSY";

let running = 0;
const waiting: (() => void)[] = [];

async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const since = performance.now();
  if (running < AT_ONCE) {
    running++;
  } else if (waiting.length < MAX_WAITING) {
    // Woken with the place of the one that finished, so `running` stays as it is.
    await new Promise<void>((wake) => waiting.push(wake));
  } else {
    throw busy();
  }
  try {
    if (performance.now() - since > MAX_WAIT_MS) {
      throw busy();
    }
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) {
      next();
    } else {
      running--;
    }
  }
}

/** The same whoever asks and whatever for, before the password is looked at: it says nothing about the account. */
const busy = () => new APIError("SERVICE_UNAVAILABLE", { code: PASSWORDS_BUSY, message: "Tuti is busy right now. Try again in a minute." });

/** Better Auth's `emailAndPassword.password`: every endpoint of its that sets or checks a password goes through these. */
export const passwords = {
  hash: (password: string) => inTurn(() => hashPassword(password)),
  verify: (asked: { hash: string; password: string }) => inTurn(() => verifyPassword(asked)),
};
