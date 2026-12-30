import { randomUUID } from "node:crypto";

import { configFile, startDeBounceFake } from "@tuti/testkit";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { isDisposableEmail, listedDisposable } from "./disposable-emails";

test.each([
  ["sam@mailinator.com", true],
  ["Sam@MAILINATOR.com.", true],
  ["sam@mailinator.com\u3002", true],
  ["sam@inbox.mailinator.com", true],
  // Listed as xn--5nx.cc.
  ["sam@灵.cc", true],
  ["mailinator.com", true],
  ["sam@mailinator.com.acme.example", false],
  ["sam@gmail.com", false],
  // Privacy relays are real inboxes.
  ["sam@duck.com", false],
  ["sam@simplelogin.com", false],
  ["sam@com", false],
  ["sam@mailinator.com...", true],
  // Longer than any domain name can be: not one.
  [`sam@${"a.".repeat(120)}mailinator.com`, false],
])("the list: %s is %s", (address, disposable) => {
  expect(listedDisposable(address)).toBe(disposable);
});

const debounce = await startDeBounceFake();
beforeAll(() => vi.stubEnv("DEBOUNCE_URL", debounce.env.DEBOUNCE_URL));
afterAll(() => debounce.close());
beforeEach(() => {
  debounce.asked.length = 0;
  vi.stubEnv("TUTI_CONFIG", configFile({ disposableEmails: { debounce: true } }));
});

/** A domain no test asked about before: answers are kept for the whole process. */
const fresh = () => `${randomUUID().slice(0, 8)}.example`;

test("DeBounce is asked only where it's on, about the domain alone, once per domain", async () => {
  const [throwaway, acme] = [fresh(), fresh()];
  debounce.disposable.add(throwaway);
  vi.stubEnv("TUTI_CONFIG", configFile({}));
  expect(await isDisposableEmail(`sam@${throwaway}`)).toBe(false);
  expect(debounce.asked).toEqual([]);

  vi.stubEnv("TUTI_CONFIG", configFile({ disposableEmails: { debounce: true } }));
  expect(await isDisposableEmail(`sam@${throwaway}`)).toBe(true);
  expect(await isDisposableEmail(`kim@${throwaway}`)).toBe(true);
  expect(await isDisposableEmail(`sam@${acme}`)).toBe(false);
  // The list's own domains aren't asked about.
  expect(await isDisposableEmail("sam@mailinator.com")).toBe(true);
  expect(debounce.asked).toEqual([throwaway, acme]);
});

test("DeBounce failing lets the address through, and is asked again next time", async () => {
  const domain = fresh();
  debounce.disposable.add(domain);
  debounce.fail = 503;
  try {
    expect(await isDisposableEmail(`sam@${domain}`)).toBe(false);
  } finally {
    debounce.fail = null;
  }
  expect(await isDisposableEmail(`sam@${domain}`)).toBe(true);
  expect(debounce.asked).toEqual([domain, domain]);
});

test("DeBounce's answer is kept for a month, then asked again", async () => {
  const domain = fresh();
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    expect(await isDisposableEmail(`sam@${domain}`)).toBe(false);
    vi.setSystemTime(Date.now() + 29 * 24 * 60 * 60_000);
    expect(await isDisposableEmail(`sam@${domain}`)).toBe(false);
    debounce.disposable.add(domain);
    vi.setSystemTime(Date.now() + 2 * 24 * 60 * 60_000);
    expect(await isDisposableEmail(`sam@${domain}`)).toBe(true);
    expect(debounce.asked).toEqual([domain, domain]);
  } finally {
    vi.useRealTimers();
  }
});

test.each(["headers", "body"] as const)("DeBounce stalling (its %s) for 2 seconds lets the address through, and is asked again next time", async (stalls) => {
  const domain = fresh();
  debounce.hang = stalls;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const answer = isDisposableEmail(`sam@${domain}`);
    // Real I/O: the request reaches the fake before the clock moves.
    while (debounce.asked.length === 0) await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(1_999);
    let settled = false;
    void answer.then(() => (settled = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await answer).toBe(false);
  } finally {
    vi.useRealTimers();
    debounce.hang = null;
  }
  expect(await isDisposableEmail(`sam@${domain}`)).toBe(false);
  expect(debounce.asked).toEqual([domain, domain]);
});
