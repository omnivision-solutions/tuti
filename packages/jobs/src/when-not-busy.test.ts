import { afterEach, beforeEach, expect, test, vi } from "vitest";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The module anew (what it knows of the provider is the process's), and a refusal as the AI client it's loaded with throws it. */
const load = async () => {
  vi.resetModules();
  const [{ whenNotBusy }, { requestFailed }] = [await import("./when-not-busy"), await import("@tuti/shared")];
  return { whenNotBusy, busy: (retryAfter: string | null = null) => requestFailed("AI request failed", 429, "too many", retryAfter) };
};

/** Requests as a provider gets them: each answered, or refused, when the test says. */
function provider() {
  const asked: { answer: (text: string) => void; refuse: (error: Error) => void }[] = [];
  return { asked, ask: () => new Promise<string>((answer, refuse) => asked.push({ answer, refuse })) };
}

test("a provider that refuses a request for now is left half free: no page's request goes out till fewer than half are under way, for five minutes", async () => {
  const { whenNotBusy, busy } = await load();
  const { asked, ask } = provider();
  const giveUpAt = Date.now() + 60 * 60_000;
  const answers = Array.from({ length: 6 }, () => whenNotBusy(giveUpAt, ask));
  expect(asked).toHaveLength(6);
  // Three at once from now on.
  asked[0]!.refuse(busy("1"));
  await vi.advanceTimersByTimeAsync(10_000);
  answers.push(whenNotBusy(giveUpAt, ask));
  expect(asked).toHaveLength(6);
  asked[1]!.answer("one");
  asked[2]!.answer("two");
  await vi.advanceTimersByTimeAsync(0);
  expect(asked).toHaveLength(6);
  asked[3]!.answer("three");
  await vi.advanceTimersByTimeAsync(0);
  expect(asked).toHaveLength(7);
  asked[4]!.answer("four");
  await vi.advanceTimersByTimeAsync(0);
  expect(asked).toHaveLength(8);
  // Five minutes on, as many as there are.
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  answers.push(...Array.from({ length: 6 }, () => whenNotBusy(giveUpAt, ask)));
  expect(asked).toHaveLength(14);
  asked.slice(5).forEach(({ answer }) => answer("the rest"));
  expect(await Promise.all(answers)).toHaveLength(13);
});

test("asked again after the wait it names, or two seconds and twice as long each time; past the run's time it fails with the refusal; any other failure at once", async () => {
  const { whenNotBusy, busy } = await load();
  const { asked, ask } = provider();
  const failed = whenNotBusy(Date.now() + 60_000, ask).catch((error: Error) => error.message);
  asked[0]!.refuse(busy("20"));
  await vi.advanceTimersByTimeAsync(19_999);
  expect(asked).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(asked).toHaveLength(2);
  asked[1]!.refuse(busy());
  await vi.advanceTimersByTimeAsync(3_999);
  expect(asked).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(asked).toHaveLength(3);
  // 36 seconds left, and it asks for 40.
  asked[2]!.refuse(busy("40"));
  expect(await failed).toBe("AI request failed (429): too many");
  const refused = whenNotBusy(Date.now() + 60_000, ask).catch((error: Error) => error.message);
  asked[3]!.refuse(new Error("The product's language setting changed"));
  expect(await refused).toBe("The product's language setting changed");
});
