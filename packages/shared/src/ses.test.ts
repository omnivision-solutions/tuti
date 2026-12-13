import { generateKeyPairSync } from "node:crypto";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { afterEach, expect, test, vi } from "vitest";

import { startSesFake } from "@tuti/testkit/ses";

import { log } from "./log";
import { DKIM_SELECTOR, projectEmailDkimKey } from "./project-email";
import { ses } from "./ses";

afterEach(() => vi.unstubAllEnvs());

test("a send SES refuses fails with a message of Tuti's own: SES's answer, which can name the server's AWS account, goes to the log only", async () => {
  const fake = await startSesFake();
  const error = vi.spyOn(log, "error").mockImplementation(() => {});
  try {
    for (const [name, value] of Object.entries(fake.env)) {
      vi.stubEnv(name, value);
    }
    await ses()!.createTenant("tuti-support-project-3");
    fake.respond = (path) => (path === "/v2/email/outbound-emails" ? 403 : undefined);
    const sent = ses()!.sendEmail(Buffer.from("Hi"), ["e2e-kim@example.com"], "tuti-support-project-3", { project: "p" });
    await expect(sent).rejects.toThrow(/^SES didn't send the email under tuti-support-project-3$/);
    expect(error).toHaveBeenCalledWith("SES didn't send an email", expect.objectContaining({ error: expect.stringContaining("Internal failure") }));
  } finally {
    error.mockRestore();
    await fake.close();
  }
});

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

test("an email's send has a deadline by its size (100 KB a second at the slowest), other calls 20 seconds", async () => {
  const fake = await startSesFake();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const deadlines: number[] = [];
  const deadline = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => (deadlines.push(ms), timeout(ms)));
  try {
    for (const [name, value] of Object.entries(fake.env)) {
      vi.stubEnv(name, value);
    }
    await ses()!.createTenant("tuti-support-project-2");
    // 6 MB of message: 8 MB as base64 in the request, 80 seconds at 100 KB a second.
    await ses()!.sendEmail(Buffer.alloc(6_000_000, "a"), ["e2e-kim@example.com"], "tuti-support-project-2", { project: "p" });
    expect(deadlines[0]).toBe(20_000);
    expect(deadlines[1]).toBeGreaterThan(20_000 + 80_000);
    expect(deadlines[1]).toBeLessThan(20_000 + 81_000);
  } finally {
    deadline.mockRestore();
    await fake.close();
  }
});

test("a team's domain on the server's records: SES signs with the server's key under its selector, and sends from rp.<domain>, or its own MAIL FROM while that fails", async () => {
  const fake = await startSesFake();
  try {
    for (const [name, value] of Object.entries(fake.env)) {
      vi.stubEnv(name, value);
    }
    const key = projectEmailDkimKey()!;
    const api = ses()!;
    expect(await api.addDomain("help.example.com", "project-1", { selector: DKIM_SELECTOR, privateKey: key.privateKey })).toEqual({ tokens: [DKIM_SELECTOR] });
    await api.setMailFrom("help.example.com", "rp.help.example.com");
    // The fake takes a key as SES does: base64, RSA of 1024 or 2048 bits.
    expect(fake.identities.get("help.example.com")).toMatchObject({
      tags: { "tuti-project": "project-1" },
      signing: { selector: "tuti", privateKey: key.privateKey },
      mailFrom: { domain: "rp.help.example.com", behaviorOnMxFailure: "USE_DEFAULT_VALUE" },
    });
    expect(await api.identity("help.example.com")).toEqual({ verified: false, failed: false, tokens: ["tuti"], projectId: "project-1", mailFrom: "rp.help.example.com", mailFromFailed: false });
    // A key SES wouldn't take is refused, not taken quietly.
    await expect(api.addDomain("other.example.com", "project-1", { selector: DKIM_SELECTOR, privateKey: "not a key" })).rejects.toThrow("failed with 400");
    await expect(api.setMailFrom("missing.example.com", "rp.missing.example.com")).rejects.toThrow("doesn't have missing.example.com");
  } finally {
    await fake.close();
  }
});

test("a change of key: SES signs a domain it has with the new key and checks it again, unverified till it finds it", async () => {
  const fake = await startSesFake();
  try {
    for (const [name, value] of Object.entries(fake.env)) {
      vi.stubEnv(name, value);
    }
    const api = ses()!;
    await api.addDomain("help.example.com", "project-1", { selector: DKIM_SELECTOR, privateKey: projectEmailDkimKey()!.privateKey });
    fake.identities.get("help.example.com")!.verified = true;
    expect(await api.identity("help.example.com")).toMatchObject({ verified: true });

    const next = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs1", format: "der" }).toString("base64");
    await api.setDkimKey("help.example.com", { selector: DKIM_SELECTOR, privateKey: next });
    expect(fake.identities.get("help.example.com")).toMatchObject({ signing: { selector: "tuti", privateKey: next } });
    expect(await api.identity("help.example.com")).toMatchObject({ verified: false, tokens: ["tuti"] });
    await expect(api.setDkimKey("help.example.com", { selector: DKIM_SELECTOR, privateKey: "not a key" })).rejects.toThrow("failed with 400");
    // Verified for sending while its DKIM is checked again: not verified; through SES's own DNS trouble, still verified.
    Object.assign(fake.identities.get("help.example.com")!, { verified: true, dkimStatus: "PENDING" });
    expect(await api.identity("help.example.com")).toMatchObject({ verified: false });
    fake.identities.get("help.example.com")!.dkimStatus = "TEMPORARY_FAILURE";
    expect(await api.identity("help.example.com")).toMatchObject({ verified: true });
    await expect(api.setDkimKey("missing.example.com", { selector: DKIM_SELECTOR, privateKey: next })).rejects.toThrow("doesn't have missing.example.com");
  } finally {
    await fake.close();
  }
});
