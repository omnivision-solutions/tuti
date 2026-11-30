import { afterEach, beforeEach, expect, test, vi } from "vitest";

const listModels = vi.fn();
vi.mock("@tuti/shared", () => ({ listModels }));

/** The estimate's model prices (the glossary's confirm dialog): kept 10 minutes, waited on at most 2 seconds. */

// Each test with the module fresh, so its prices start empty whatever ran before.
let modelPrices: typeof import("./model-prices").modelPrices;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.resetModules();
  ({ modelPrices } = await import("./model-prices"));
});
afterEach(() => vi.useRealTimers());

const model = { id: "acme/tiny", name: "Tiny", input: 1e-7, output: 4e-7, tools: true };

test("an endpoint that doesn't answer soon gives no prices after 2 seconds, rather than holding the estimate", async () => {
  listModels.mockReturnValueOnce(new Promise(() => {}));
  let answer: unknown = "waiting";
  void modelPrices().then((prices) => (answer = prices));
  await vi.advanceTimersByTimeAsync(1_999);
  expect(answer).toBe("waiting");
  await vi.advanceTimersByTimeAsync(1);
  expect(answer).toBeNull();
});

test("prices answered are kept 10 minutes, then asked for again", async () => {
  listModels.mockResolvedValue([model]);
  expect((await modelPrices())?.get("acme/tiny")).toEqual(model);
  const asked = listModels.mock.calls.length;
  await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
  await modelPrices();
  expect(listModels.mock.calls.length).toBe(asked);
  await vi.advanceTimersByTimeAsync(1);
  await modelPrices();
  expect(listModels.mock.calls.length).toBe(asked + 1);
});
