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
  const [{ askedAgain, modelRefused, whenNotBusy }, { askProvider, requestFailed }] = [await import("./when-not-busy"), await import("@tuti/shared")];
  return { askedAgain, askProvider, requestFailed, modelRefused, whenNotBusy, busy: (retryAfter: string | null = null) => requestFailed("AI request failed", 429, "too many", retryAfter) };
};

/** Requests as a provider gets them: each answered, or refused, when the test says. */
function provider() {
  const asked: { answer: (text: string) => void; refuse: (error: Error) => void }[] = [];
  return { asked, ask: () => new Promise<string>((answer, refuse) => asked.push({ answer, refuse })) };
}

/** Ends `asked[i]` well, and gives those in line time to go. */
const end = async (asked: { answer: (text: string) => void }[], i: number) => {
  asked[i]!.answer("fine");
  await vi.advanceTimersByTimeAsync(1_000);
};

test("a model's pages begin with four requests, and one more goes each time the last there was room for is answered", async () => {
  const { whenNotBusy } = await load();
  const { asked, ask } = provider();
  const answers = Array.from({ length: 12 }, () => whenNotBusy("a", Date.now() + 5 * 60_000, ask));
  expect(asked).toHaveLength(4);
  const out: number[] = [];
  // The fourth was the last there was room for, then the sixth: each makes room for two, the fifth for one.
  for (const i of [3, 4, 5]) {
    await end(asked, i);
    out.push(asked.length);
  }
  expect(out).toEqual([6, 7, 9]);
  // However long the line, nobody gives up on a model that never refused: the run's time is for one that does.
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  for (let i = 0; i < 12; i++) await end(asked, i);
  expect(await Promise.all(answers)).toHaveLength(12);
});

test("refused, a third fewer go out for five minutes, once for those refused together; then one more a round, not one for each answered", async () => {
  const { whenNotBusy, busy } = await load();
  const { asked, ask } = provider();
  const answers = Array.from({ length: 60 }, () => whenNotBusy("a", Date.now() + 60 * 60_000, ask));
  const refusedTogether = asked.slice();
  refusedTogether.forEach(({ refuse }) => refuse(busy("1")));
  await vi.advanceTimersByTimeAsync(1_000);
  let ended = 4;
  /** How many are under way, once `rounds` more have each ended. */
  const underWay = async (rounds: number) => {
    for (let i = 0; i < rounds; i++) await end(asked, ended++);
    return asked.length - ended;
  };
  // Two thirds of four, however many ends.
  expect(asked).toHaveLength(4 + 2);
  expect(await underWay(8)).toBe(2);
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  // Two rounds of two for the third, then three for the fourth.
  expect(await underWay(2)).toBe(2);
  expect(await underWay(2)).toBe(3);
  while (ended < asked.length) await end(asked, ended++);
  expect(await Promise.all(answers)).toHaveLength(60);
});

test("a model that refused once and has answered since: one long in line isn't given up on", async () => {
  const { whenNotBusy, busy } = await load();
  const { asked, ask } = provider();
  const first = whenNotBusy("a", Date.now() + 60_000, ask);
  asked[0]!.refuse(busy("1"));
  await vi.advanceTimersByTimeAsync(1_000);
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  // The one there's room for still under way.
  const second = whenNotBusy("a", Date.now() + 1_000, ask);
  await vi.advanceTimersByTimeAsync(60_000);
  await end(asked, 1);
  await end(asked, 2);
  expect(await Promise.all([first, second])).toEqual(["fine", "fine"]);
});

test("one refused is asked again before those waiting their first turn", async () => {
  const { whenNotBusy, busy } = await load();
  const asked: { name: string; answer: (text: string) => void; refuse: (error: Error) => void }[] = [];
  const send = (name: string) => whenNotBusy("a", Date.now() + 5 * 60_000, () => new Promise<string>((answer, refuse) => asked.push({ name, answer, refuse })));
  const answers = ["1", "2", "3", "4", "5", "6"].map(send);
  asked[0]!.refuse(busy("1"));
  await vi.advanceTimersByTimeAsync(2_000);
  // Room for two.
  for (const i of [1, 2, 3]) await end(asked, i);
  expect(asked.slice(4).map(({ name }) => name)).toEqual(["1", "5"]);
  for (const i of [4, 5, 6]) await end(asked, i);
  expect(await Promise.all(answers)).toHaveLength(6);
});

test("a customer's message refused on the same model makes its pages leave room too, once till they have; on another model, nothing", async () => {
  const { modelRefused, whenNotBusy } = await load();
  const { asked, ask } = provider();
  const answers = Array.from({ length: 12 }, () => whenNotBusy("a", Date.now() + 5 * 60_000, ask));
  modelRefused("b");
  await end(asked, 3);
  // Five under way, and room for five: three from now on.
  expect(asked).toHaveLength(6);
  modelRefused("a");
  modelRefused("a");
  await end(asked, 0);
  await end(asked, 1);
  expect(asked).toHaveLength(6);
  await end(asked, 2);
  expect(asked).toHaveLength(7);
  for (let i = 4; i < 12; i++) await end(asked, i);
  expect(await Promise.all(answers)).toHaveLength(12);
});

test("asked again after the wait it names, or two seconds and twice as long each time; past the run's time it fails with the refusal; any other failure at once", async () => {
  const { whenNotBusy, busy } = await load();
  const { asked, ask } = provider();
  const failed = whenNotBusy("a", Date.now() + 60_000, ask).catch((error: Error) => error.message);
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
  const refused = whenNotBusy("a", Date.now() + 60_000, ask).catch((error: Error) => error.message);
  asked[3]!.refuse(new Error("The product's language setting changed"));
  expect(await refused).toBe("The product's language setting changed");
});

test("one waiting its turn past its run's time gives up then, though nothing under way has ended", async () => {
  const { whenNotBusy, busy } = await load();
  const { asked, ask } = provider();
  const giveUpAt = Date.now() + 60_000;
  void whenNotBusy("a", giveUpAt, ask);
  const refused = whenNotBusy("a", giveUpAt, ask).catch((error: Error) => error.message);
  asked[1]!.refuse(busy("1"));
  await vi.advanceTimersByTimeAsync(0);
  const late = whenNotBusy("a", giveUpAt, ask).catch((error: Error) => error.message);
  await vi.advanceTimersByTimeAsync(61_000);
  expect(await Promise.all([refused, late])).toEqual(["AI request failed (429): too many", "The provider takes no more requests for now"]);
  expect(asked).toHaveLength(2);
});

test("a model that refuses everything holds up only its own pages, and after 75 seconds they give up at its next refusal, or waiting their turn", async () => {
  const { whenNotBusy, busy } = await load();
  const giveUpAt = () => Date.now() + 5 * 60_000;
  const said = (request: Promise<string>) => request.catch((error: Error) => error.message);
  const refusing = vi.fn(async () => Promise.reject(busy()));
  const early = Array.from({ length: 6 }, () => said(whenNotBusy("refuses", giveUpAt(), refusing)));
  await vi.advanceTimersByTimeAsync(10_000);
  // Another project's model, asked as if nothing were wrong.
  const { asked, ask } = provider();
  const others = Array.from({ length: 4 }, () => whenNotBusy("fine", giveUpAt(), ask));
  expect(asked).toHaveLength(4);
  asked.forEach(({ answer }) => answer("fine"));
  await Promise.all(others);
  // Well before their own five minutes.
  await vi.advanceTimersByTimeAsync(2 * 60_000);
  expect(new Set(await Promise.all(early))).toEqual(new Set(["AI request failed (429): too many"]));
  refusing.mockClear();
  const late = [said(whenNotBusy("refuses", giveUpAt(), refusing)), said(whenNotBusy("refuses", giveUpAt(), refusing))];
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await Promise.all(late)).toEqual(["AI request failed (429): too many", "The provider takes no more requests for now"]);
  expect(refusing).toHaveBeenCalledTimes(1);
});

test("a model that names a wait isn't taken for one that refuses everything while that lasts: another page refused meanwhile waits too", async () => {
  const { whenNotBusy, busy } = await load();
  const { asked, ask } = provider();
  const giveUpAt = Date.now() + 5 * 60_000;
  const answers = [whenNotBusy("a", giveUpAt, ask)];
  asked[0]!.refuse(busy("100"));
  await vi.advanceTimersByTimeAsync(80_000);
  answers.push(whenNotBusy("a", giveUpAt, ask));
  asked[1]!.refuse(busy("20"));
  await vi.advanceTimersByTimeAsync(21_000);
  asked[2]!.answer("fine");
  await vi.advanceTimersByTimeAsync(1_000);
  asked[3]!.answer("fine");
  expect(await Promise.all(answers)).toEqual(["fine", "fine"]);
});

test("a refusal, then another failure: a page refused a while later still waits", async () => {
  const { whenNotBusy, busy } = await load();
  const { asked, ask } = provider();
  const giveUpAt = Date.now() + 5 * 60_000;
  const failed = whenNotBusy("a", giveUpAt, ask).catch((error: Error) => error.message);
  asked[0]!.refuse(busy("1"));
  await vi.advanceTimersByTimeAsync(1_000);
  asked[1]!.refuse(new Error("timed out"));
  expect(await failed).toBe("timed out");
  await vi.advanceTimersByTimeAsync(80_000);
  const later = whenNotBusy("a", giveUpAt, ask);
  asked[2]!.refuse(busy("1"));
  await vi.advanceTimersByTimeAsync(1_000);
  asked[3]!.answer("fine");
  expect(await later).toBe("fine");
});

test.each([
  { says: "no wait", retryAfter: null, jitter: 0 },
  { says: "no wait", retryAfter: null, jitter: 0.99 },
  { says: "10 s each time", retryAfter: "10", jitter: 0 },
  { says: "10 s each time", retryAfter: "10", jitter: 0.99 },
])("a model that limits by the minute, refusing everything for just over one ($says; jitter $jitter): every request waits, and is answered once", async ({ retryAfter, jitter }) => {
  vi.spyOn(Math, "random").mockReturnValue(jitter);
  const { whenNotBusy, busy } = await load();
  const start = Date.now();
  const answered = vi.fn();
  const pages = Array.from({ length: 12 }, (_, page) =>
    whenNotBusy("a", start + 5 * 60_000, async () => {
      if (Date.now() - start < 61_000) throw busy(retryAfter);
      answered(page);
      return "fine";
    }),
  );
  const done = Promise.allSettled(pages);
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(await done).toEqual(pages.map(() => ({ status: "fulfilled", value: "fine" })));
  expect(answered).toHaveBeenCalledTimes(12);
});

test("room that comes past the run's time isn't taken", async () => {
  const { whenNotBusy, busy } = await load();
  const { asked, ask } = provider();
  const giveUpAt = Date.now() + 60_000;
  const first = whenNotBusy("a", giveUpAt, ask);
  void whenNotBusy("a", giveUpAt, ask).catch(() => {});
  asked[1]!.refuse(busy("50"));
  await vi.advanceTimersByTimeAsync(0);
  const late = whenNotBusy("a", giveUpAt, ask).catch((error: Error) => error.message);
  await vi.advanceTimersByTimeAsync(60_000);
  // Its last look at the line was in time; the next is not, and finds room.
  asked[0]!.answer("fine");
  await first;
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await late).toBe("The provider takes no more requests for now");
  expect(asked).toHaveLength(2);
});

test.each([
  { named: "5", waits: [5_000, 5_000, 5_000, 5_000, 5_000, 5_000] },
  { named: "0", waits: [250, 500, 1_000, 2_000] },
])("refused again and again, a wait it names ($named s) is kept to; one of nothing grows", async ({ named, waits }) => {
  const { whenNotBusy, busy } = await load();
  const { asked, ask } = provider();
  const answer = whenNotBusy("a", Date.now() + 60_000, ask);
  for (const [i, ms] of waits.entries()) {
    asked[i]!.refuse(busy(named));
    await vi.advanceTimersByTimeAsync(ms - 1);
    expect(asked).toHaveLength(i + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked).toHaveLength(i + 2);
  }
  asked.at(-1)!.answer("fine");
  expect(await answer).toBe("fine");
});

type Client = Awaited<ReturnType<typeof load>>;
/** fetch failing this way, as the AI client throws it. */
const failing = (error: Error) => async ({ askProvider }: Client) => {
  vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(error);
  return askProvider("https://ai.example/v1", {}).catch((thrown: Error) => thrown);
};

test.each([
  { what: "an error on the provider's side", error: ({ requestFailed }: Client) => requestFailed("AI request failed", 503, "overloaded"), wait: 2_000 },
  { what: "a refusal naming no wait", error: ({ busy }: Client) => busy(), wait: 2_000 },
  { what: "a refusal naming its wait", error: ({ busy }: Client) => busy("20"), wait: 20_000 },
  { what: "a dropped connection", error: failing(new TypeError("fetch failed")), wait: 2_000 },
  { what: "a refusal naming too long a wait", error: ({ busy }: Client) => busy("61"), wait: null },
  { what: "a time limit, whose answer may be paid for", error: failing(new DOMException("timed out", "TimeoutError")), wait: null },
  { what: "a reply cut off, which may be paid for", error: failing(new TypeError("terminated")), wait: null },
  { what: "a request turned down for good", error: ({ requestFailed }: Client) => requestFailed("AI request failed", 402, "no credits"), wait: null },
  { what: "an answer that came and can't be used", error: () => new Error("The AI reply had no text"), wait: null },
])("a long run's request, $what: asked once more only where nothing was answered", async ({ error, wait }) => {
  const client = await load();
  const failed = (await error(client)) as Error;
  const { asked, ask } = provider();
  const answer = client.askedAgain(ask).catch((thrown: unknown) => thrown);
  asked[0]!.refuse(failed);
  if (wait === null) {
    expect(await answer).toBe(failed);
    expect(asked).toHaveLength(1);
    return;
  }
  await vi.advanceTimersByTimeAsync(wait - 1);
  expect(asked).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  // Once more, and no more.
  const again = client.busy();
  asked[1]!.refuse(again);
  expect(await answer).toBe(again);
  expect(asked).toHaveLength(2);
});

test("a long run whose time is up while it waits asks nothing more", async () => {
  const { askedAgain, busy } = await load();
  const { asked, ask } = provider();
  const deadline = new AbortController();
  const answer = askedAgain(ask, deadline.signal).catch((thrown: unknown) => thrown);
  asked[0]!.refuse(busy());
  deadline.abort(new Error("over"));
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await answer).toMatchObject({ message: "over" });
  expect(asked).toHaveLength(1);
});
