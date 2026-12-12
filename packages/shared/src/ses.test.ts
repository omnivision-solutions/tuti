import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { afterEach, expect, test, vi } from "vitest";

import { startSesFake } from "@tuti/testkit/ses";

import { ses } from "./ses";

afterEach(() => vi.unstubAllEnvs());

test("an answer cut off partway fails the call, not reads as an empty answer", async () => {
  const fake = await startSesFake();
  try {
    for (const [name, value] of Object.entries(fake.env)) {
      vi.stubEnv(name, value);
    }
    fake.respond = () => "cut-off";
    // Read as empty, it would save a domain with no DKIM records to publish.
    await expect(ses()!.addDomain("help.example.com", "project-1")).rejects.toThrow();
  } finally {
    await fake.close();
  }
});

test("a call SES fails (5xx) or throttles (429) is tried again, four tries in all", async () => {
  const fake = await startSesFake();
  try {
    for (const [name, value] of Object.entries(fake.env)) {
      vi.stubEnv(name, value);
    }
    const answers = [500, 429];
    fake.respond = () => answers.shift();
    await ses()!.createTenant("tuti-support-project-1");
    expect(fake.calls).toEqual(Array(3).fill("POST /v2/email/tenants"));
    expect(fake.tenants.has("tuti-support-project-1")).toBe(true);

    fake.calls.length = 0;
    fake.respond = () => 503;
    await expect(ses()!.createTenant("tuti-support-project-2")).rejects.toThrow("failed with 503");
    expect(fake.calls).toHaveLength(4);
  } finally {
    await fake.close();
  }
});

/** A full garbage collection, without starting Node with --expose-gc. */
function collectGarbage() {
  setFlagsFromString("--expose-gc");
  (runInNewContext("gc") as () => void)();
}

test("a call SES never answers ends at the deadline", async () => {
  const fake = await startSesFake();
  // The deadline, short for the test; SES holding its answer until the test is over.
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const deadline = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => timeout(50));
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  try {
    for (const [name, value] of Object.entries(fake.env)) {
      vi.stubEnv(name, value);
    }
    fake.respond = () => {
      // Garbage collected meanwhile, as a busy server may be: the deadline must still end the call.
      collectGarbage();
      return held;
    };
    await expect(ses()!.createTenant("tuti-support-project-1")).rejects.toThrow(/timeout/);
    expect(deadline).toHaveBeenCalled();
  } finally {
    release();
    deadline.mockRestore();
    await fake.close();
  }
});
