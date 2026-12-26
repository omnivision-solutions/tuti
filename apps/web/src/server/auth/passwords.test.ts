import { hashPassword, verifyPassword } from "better-auth/crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { passwords } from "./passwords";

// Better Auth's hash, held until the test lets it go (`held`): what's checked is who runs, who waits and who's refused.
vi.mock("better-auth/crypto", async (original) => {
  const real = await original<typeof import("better-auth/crypto")>();
  return { ...real, hashPassword: vi.fn(real.hashPassword) };
});

let held: Record<string, { finish: () => void; fail: () => void }>;

const hold = () =>
  vi.mocked(hashPassword).mockImplementation(
    (password) =>
      new Promise((resolve, reject) => {
        held[password] = { finish: () => resolve(`hash of ${password}`), fail: () => reject(new Error("no memory")) };
      }),
  );

/** Lets what a finished one woke start (promises only: nothing here waits on a timer). */
const settled = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  held = {};
});

afterEach(() => {
  vi.useRealTimers();
  vi.mocked(hashPassword).mockReset();
});

test("a hash is Better Auth's own, and so is the check", async () => {
  const { hashPassword: real } = await vi.importActual<typeof import("better-auth/crypto")>("better-auth/crypto");
  vi.mocked(hashPassword).mockImplementation(real);

  const kept = await real("correct horse"); // an account's from before
  expect(await passwords.verify({ hash: kept, password: "correct horse" })).toBe(true);
  expect(await passwords.verify({ hash: kept, password: "wrong horse" })).toBe(false);
  expect(await verifyPassword({ hash: await passwords.hash("correct horse"), password: "correct horse" })).toBe(true);
});

test("two at a time, the rest in the order they came, and one that fails gives its place to the next", async () => {
  hold();
  const asked = ["a", "b", "c", "d", "e"].map((password) => passwords.hash(password).catch((error: Error) => error.message));
  await settled();
  expect(Object.keys(held)).toEqual(["a", "b"]);

  held.b!.fail();
  await settled();
  expect(Object.keys(held)).toEqual(["a", "b", "c"]);

  held.a!.finish();
  held.c!.finish();
  await settled();
  expect(Object.keys(held)).toEqual(["a", "b", "c", "d", "e"]);

  held.d!.finish();
  held.e!.finish();
  expect(await Promise.all(asked)).toEqual(["hash of a", "no memory", "hash of c", "hash of d", "hash of e"]);

  // Every place is free again: two start at once, not one.
  const after = ["f", "g"].map((password) => passwords.hash(password));
  await settled();
  expect(Object.keys(held).slice(5)).toEqual(["f", "g"]);
  held.f!.finish();
  held.g!.finish();
  await Promise.all(after);
});

test("one that waited over 30 seconds is told to try again, unhashed, and the next has its place", async () => {
  hold();
  vi.useFakeTimers({ toFake: ["performance"] });
  const running = [passwords.hash("a"), passwords.hash("b")];
  const late = passwords.hash("late").catch((error: unknown) => error);
  vi.advanceTimersByTime(20_000);
  const next = passwords.hash("next");
  vi.advanceTimersByTime(10_001);

  held.a!.finish();
  expect(await late).toMatchObject({ statusCode: 503, body: { message: "Tuti is busy right now. Try again in a minute." } });
  await settled();
  expect(Object.keys(held)).toEqual(["a", "b", "next"]);
  held.b!.finish();
  held.next!.finish();
  await Promise.all([...running, next]);
});
