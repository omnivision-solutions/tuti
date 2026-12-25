// @vitest-environment happy-dom
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";
import { configFile } from "@tuti/testkit";
import { Analytics } from "@tuti/ui/analytics";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

type Sent = { uuid: string; event: string; properties: Record<string, unknown> };

/** A stand-in for PostHog on this machine: the events it was sent, in the order they happened (their ids sort by time). */
async function startHost() {
  const sent: Sent[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    if (request.method === "POST" && body.length) {
      const text = (body[0] === 0x1f ? gunzipSync(body) : body).toString();
      const data = JSON.parse(text.startsWith("data=") ? Buffer.from(decodeURIComponent(text.slice(5)), "base64").toString() : text) as Sent | { batch: Sent[] };
      sent.push(...("batch" in data ? data.batch : [data]));
    }
    response
      .writeHead(200, { "access-control-allow-origin": request.headers.origin ?? "*", "access-control-allow-headers": "content-type", "content-type": "application/json" })
      .end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    events: () => [...sent].sort((a, b) => (a.uuid < b.uuid ? -1 : 1)),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("sends one page view at load and one per change of path, and stores nothing in the browser", async () => {
  const browser = (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM;
  const host = await startHost();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("TUTI_CONFIG", configFile({ analytics: { posthogKey: "phc_test", posthogHost: host.url } }));
  // PostHog sends nothing from a browser a script drives, which happy-dom says it is.
  const driven = vi.spyOn(navigator, "webdriver", "get").mockReturnValue(false);
  browser.setURL("http://tuti.example/?token=secret");
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  try {
    await act(async () => root.render(createElement(Analytics, { key: "one" })));
    // PostHog's script first, however long it takes to load.
    await vi.dynamicImportSettled();
    await vi.waitFor(() => expect(host.events()).toHaveLength(1));

    window.history.pushState(null, "", "/pricing?token=secret");
    // The same page: another query, another hash.
    window.history.pushState(null, "", "/pricing?plan=growth#faq");
    window.history.replaceState(null, "", "/pricing#faq");
    // Another layout's analytics, as after a client navigation between two: nothing counted twice after it.
    await act(async () => root.render(createElement(Analytics, { key: "two" })));
    await vi.dynamicImportSettled();
    // A page left at once, before React shows it, and the one it sends you on to.
    window.history.pushState(null, "", "/old-terms");
    window.history.replaceState(null, "", "/terms");
    // Back, which a browser does in a later task: it changes the address, then says so.
    await new Promise((resolve) => setTimeout(resolve));
    browser.setURL("http://tuti.example/pricing");
    window.dispatchEvent(new PopStateEvent("popstate"));

    // Leaving the page sends what waits to go out together.
    window.dispatchEvent(new Event("pagehide"));
    // All five, in however many requests; one counted twice makes more, and fails below.
    await vi.waitFor(() => expect(host.events().length).toBeGreaterThanOrEqual(5));
    expect(host.events().map(({ event, properties }) => [event, properties.$current_url, properties.navigation_type])).toEqual([
      ["$pageview", "http://tuti.example/", undefined],
      ["$pageview", "http://tuti.example/pricing", "pushState"],
      ["$pageview", "http://tuti.example/old-terms", "pushState"],
      ["$pageview", "http://tuti.example/terms", "replaceState"],
      ["$pageview", "http://tuti.example/pricing", "popstate"],
    ]);
    // The slim build leaves it out: every event says it, as the full build's did.
    expect(host.events().map(({ properties }) => properties.$recording_status)).toEqual(Array(5).fill("disabled"));
    expect([localStorage.length, sessionStorage.length, document.cookie]).toEqual([0, 0, ""]);
  } finally {
    await act(async () => root.unmount());
    box.remove();
    driven.mockRestore();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await host.close();
  }
});
