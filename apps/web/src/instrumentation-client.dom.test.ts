// @vitest-environment happy-dom
import { createRequire } from "node:module";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const page = new URL("https://app.example.com/app/acme/inbox");
const browsers = window.fetch;

/** Next's own request for a page's server components: the page, or the address it loads in its place when the request failed. */
let ask: () => Promise<string | object>;
/** How many more requests fail, as the browser cancels them or the server can't be reached; and how many were sent. */
let failing = 0;
let sent = 0;
/** The browser's Navigation API, which happy-dom doesn't have. */
const navigation = new EventTarget();
/** The page told it's being left, once a request of the router's is under way. */
const leave = () => window.dispatchEvent(new Event("beforeunload"));

beforeAll(async () => {
  window.fetch = async () => {
    sent++;
    if (failing-- > 0) {
      throw new TypeError("Load failed");
    }
    const response = new Response('0:{"b":"this-build","q":""}\n', { headers: { "content-type": "text/x-component" } });
    return Object.defineProperty(response, "url", { value: page.href });
  };
  // One clock for the whole file: when the page was last left is kept between tests.
  vi.useFakeTimers({ toFake: ["setTimeout", "performance"] });
  vi.stubGlobal("navigation", navigation);
  await import("@/instrumentation-client");
  // Next's build puts React's client in: here it's found in Next's copy, which asks for its bundler as it loads.
  vi.stubGlobal("__webpack_require__", { u: () => "" });
  vi.stubEnv("TURBOPACK", "1");
  const { addHookAliases } = require("next/dist/server/require-hook") as { addHookAliases: (aliases: [string, string][]) => void };
  addHookAliases([["react-server-dom-webpack/client", require.resolve("next/dist/compiled/react-server-dom-webpack/client.browser")]]);
  const { fetchServerResponse } = require("next/dist/client/components/router-reducer/fetch-server-response") as {
    fetchServerResponse: (url: URL, options: object) => ReturnType<typeof ask>;
  };
  (require("next/dist/client/navigation-build-id") as { setNavigationBuildId: (id: string) => void }).setNavigationBuildId("this-build");
  ask = () => fetchServerResponse(page, { flightRouterState: ["", {}], nextUrl: null });
});
beforeEach(() => {
  sent = 0;
  // Next's line for a request that failed.
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  // Long after this test's page was left.
  vi.advanceTimersByTime(60_000);
  vi.restoreAllMocks();
});
afterAll(() => {
  window.fetch = browsers;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/** What Next makes of a page asked for now, and after how long; `once` runs as its first request is sent. */
async function answer(once?: () => void) {
  let result: Awaited<ReturnType<typeof ask>> | undefined;
  void ask().then((value) => (result = value));
  const start = performance.now();
  while (!result) {
    await new Promise(setImmediate);
    // Next works the request's address out first, outside the page's time.
    if (sent && !result) {
      once?.();
      once = undefined;
      vi.advanceTimersByTime(50);
    }
  }
  return { loads: typeof result === "string" ? result : null, after: performance.now() - start };
}

it("asks again for a page whose request was cancelled by leaving, rather than loading the page in place of where they're going", async () => {
  failing = 1;
  expect((await answer()).loads).toBeNull();
});

it("goes on asking while the page is being left, till the next page or a download answers", async () => {
  failing = 8;
  expect((await answer(leave)).loads).toBeNull();
});

it.each([
  ["the page is left goes on asking", true, false],
  ["another page of the app is shown asks once more, as ever", false, true],
])("one asked for after %s", async (_, goesOn, sameDocument) => {
  navigation.dispatchEvent(Object.assign(new Event("navigate"), { destination: { sameDocument } }));
  failing = 8;
  expect((await answer()).loads === null).toBe(goesOn);
});

it("listens for the page being left only while it's asking, as a page that listens may not be kept for Back", async () => {
  const add = vi.spyOn(window, "addEventListener");
  const remove = vi.spyOn(window, "removeEventListener");
  const listening = () => add.mock.calls.length > 0 && remove.mock.calls.length === 0;
  let during = false;
  failing = 1;
  await answer(() => (during = listening()));
  expect(during).toBe(true);
  expect(listening()).toBe(false);
});

it("still listens for one when another has been answered", async () => {
  const ask = () => window.fetch("/", { headers: { rsc: "1" } });
  failing = 1;
  const waiting = expect(ask()).resolves.toBeInstanceOf(Response);
  await ask();
  leave();
  failing = 3;
  await vi.advanceTimersByTimeAsync(5_000);
  await waiting;
});

it("loads the page as Next does once a request really fails", async () => {
  failing = Infinity;
  const { loads, after } = await answer();
  expect(loads).toBe(page.href);
  expect(after).toBeLessThan(500);
  expect(sent).toBe(2);
});

it("does so too, 10 seconds later, when the page was being left and stayed", async () => {
  failing = Infinity;
  const { loads, after } = await answer(leave);
  expect(loads).toBe(page.href);
  expect(after).toBeGreaterThan(10_000);
  expect(after).toBeLessThan(12_000);
});

it.each<[string, RequestInit | undefined]>([
  ["a save", { method: "POST", headers: { rsc: "1" } }],
  ["a save of ours", { method: "POST", headers: { "content-type": "application/json" } }],
  ["no options", undefined],
  ["a page fetched ahead", { headers: { rsc: "1", "next-router-prefetch": "1" } }],
])("sends anything else once: %s", async (_, init) => {
  failing = 1;
  await expect(window.fetch("/", init)).rejects.toThrow("Load failed");
  expect(sent).toBe(1);
});

it("stops at once when the page is no longer wanted", async () => {
  failing = Infinity;
  const wanted = new AbortController();
  const asked = window.fetch("/", { headers: { rsc: "1" }, signal: wanted.signal });
  await new Promise(setImmediate);
  wanted.abort();
  // No time passes.
  await expect(asked).rejects.toThrow("Load failed");
});

it("answers headers it can't read as the browser does: the promise is rejected, the call doesn't throw", async () => {
  failing = 0;
  const headers = {
    get rsc(): string {
      throw new TypeError("Not a header");
    },
  };
  await expect(window.fetch("/", { headers })).rejects.toThrow("Not a header");
});
