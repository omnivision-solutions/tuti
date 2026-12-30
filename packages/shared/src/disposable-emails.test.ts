import { configFile, startDeBounceFake } from "@tuti/testkit";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

import { isDisposableEmail, listedDisposable } from "./disposable-emails";

test.each([
  ["sam@mailinator.com", true],
  ["Sam@MAILINATOR.com.", true],
  ["sam@inbox.mailinator.com", true],
  ["mailinator.com", true],
  ["sam@mailinator.com.acme.example", false],
  ["sam@gmail.com", false],
  // Privacy relays are real inboxes.
  ["sam@duck.com", false],
  ["sam@simplelogin.com", false],
  ["sam@com", false],
])("the list: %s is %s", (address, disposable) => {
  expect(listedDisposable(address)).toBe(disposable);
});

const debounce = await startDeBounceFake();
beforeAll(() => vi.stubEnv("DEBOUNCE_URL", debounce.env.DEBOUNCE_URL));
afterAll(() => debounce.close());

test("DeBounce is asked only where it's on, about the domain alone, once per domain", async () => {
  debounce.disposable.add("fresh-throwaway.example");
  vi.stubEnv("TUTI_CONFIG", configFile({}));
  expect(await isDisposableEmail("sam@fresh-throwaway.example")).toBe(false);
  expect(debounce.asked).toEqual([]);

  vi.stubEnv("TUTI_CONFIG", configFile({ disposableEmails: { debounce: true } }));
  expect(await isDisposableEmail("sam@fresh-throwaway.example")).toBe(true);
  expect(await isDisposableEmail("kim@fresh-throwaway.example")).toBe(true);
  expect(await isDisposableEmail("sam@acme.example")).toBe(false);
  // The list's own domains aren't asked about.
  expect(await isDisposableEmail("sam@mailinator.com")).toBe(true);
  expect(debounce.asked).toEqual(["fresh-throwaway.example", "acme.example"]);
});

test("DeBounce failing lets the address through, and is asked again next time", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ disposableEmails: { debounce: true } }));
  debounce.asked.length = 0;
  debounce.disposable.add("down-throwaway.example");
  debounce.fail = 503;
  expect(await isDisposableEmail("sam@down-throwaway.example")).toBe(false);
  debounce.fail = null;
  expect(await isDisposableEmail("sam@down-throwaway.example")).toBe(true);
  expect(debounce.asked).toEqual(["down-throwaway.example", "down-throwaway.example"]);
});

test("DeBounce's answer is kept for a month, then asked again", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ disposableEmails: { debounce: true } }));
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    debounce.asked.length = 0;
    expect(await isDisposableEmail("sam@monthly.example")).toBe(false);
    vi.setSystemTime(Date.now() + 29 * 24 * 60 * 60_000);
    expect(await isDisposableEmail("sam@monthly.example")).toBe(false);
    debounce.disposable.add("monthly.example");
    vi.setSystemTime(Date.now() + 2 * 24 * 60 * 60_000);
    expect(await isDisposableEmail("sam@monthly.example")).toBe(true);
    expect(debounce.asked).toEqual(["monthly.example", "monthly.example"]);
  } finally {
    vi.useRealTimers();
  }
});
