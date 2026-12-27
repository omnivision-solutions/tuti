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

/** What Next makes of a page asked for now, and after how long. */
async function answer() {
  let result: Awaited<ReturnType<typeof ask>> | undefined;
  void ask().then((value) => (result = value));
  const start = performance.now();
  while (!result) {
    await new Promise(setImmediate);
    // Next works the request's address out first, outside the page's time.
    if (sent && !result) {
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
  window.dispatchEvent(new Event("beforeunload"));
  failing = 8;
  expect((await answer()).loads).toBeNull();
});

it("loads the page as Next does once a request really fails", async () => {
  failing = Infinity;
  const { loads, after } = await answer();
  expect(loads).toBe(page.href);
  expect(after).toBeLessThan(500);
  expect(sent).toBe(2);
});

it("does so too, a while later, when the page was being left and stayed", async () => {
  window.dispatchEvent(new Event("beforeunload"));
  failing = Infinity;
  const { loads, after } = await answer();
  expect(loads).toBe(page.href);
  expect(after).toBeLessThan(12_000);
});

it.each<[string, RequestInit | undefined]>([
  ["a save", { method: "POST", headers: { "content-type": "application/json" } }],
  ["no options", undefined],
  ["a page fetched ahead", { headers: { rsc: "1", "next-router-prefetch": "1" } }],
  ["a page no longer wanted", { headers: { rsc: "1" }, signal: AbortSignal.abort() }],
])("sends anything else once: %s", async (_, init) => {
  failing = 1;
  await expect(window.fetch("/", init)).rejects.toThrow("Load failed");
  expect(sent).toBe(1);
});
