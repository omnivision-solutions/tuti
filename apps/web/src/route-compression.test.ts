import { once } from "node:events";
import { createServer, get, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { buffer } from "node:stream/consumers";
import { gunzipSync } from "node:zlib";

// @ts-expect-error Next ships it without types.
import compression from "next/dist/compiled/compression";
import { NodeNextRequest, NodeNextResponse } from "next/dist/server/base-http/node";
import { sendResponse } from "next/dist/server/send-response";
import { expect, test, vi } from "vitest";

import { GET as widgetScript } from "@/app/api/widget.js/route";

/** A route handler's answer as `next start` sends it to a browser: Next's own compression (patches/next.patch changes it), then its own way out. */
async function sent(answer: Response) {
  const compress = compression();
  const server = createServer((request, response) => {
    compress(request, response, () => {});
    void sendResponse(new NodeNextRequest(request), new NodeNextResponse(response), answer);
  }).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const [response] = (await once(get({ port, host: "127.0.0.1", headers: { "accept-encoding": "gzip" } }), "response")) as [IncomingMessage];
    const bytes = await buffer(response);
    const encoding = response.headers["content-encoding"];
    return { encoding, text: String(encoding === "gzip" ? gunzipSync(bytes) : bytes) };
  } finally {
    server.close();
  }
}

test("the widget's script reaches the customer's site compressed, whole", async () => {
  vi.stubEnv("PORTAL_URL_TEMPLATE", "https://{project}.tuti.example");
  expect(await sent(widgetScript())).toEqual({ encoding: "gzip", text: await widgetScript().text() });
});

// Its size could hint at private words beside a stranger's (a visitor's message and the team's notes on it). Next 16.5
// compresses every handler's answer: upgrading, keep these out or decide otherwise.
test.each([
  ["a portal file that may be kept, by this reader's browser alone", "text/plain", "private, max-age=300", "gzip"],
  ["the app's and the widget's calls (tRPC)", "application/json", "private, no-store", undefined],
  ["the public API and MCP, which say nothing about keeping", "application/json", null, undefined],
  ["Next's own way to say an answer isn't kept", "application/json", "private, no-cache, no-store, max-age=0, must-revalidate", undefined],
  ["a live stream", "text/event-stream", "no-store, no-transform", undefined],
  ["a picture, compressed already", "image/png", "public, max-age=300", undefined],
])("%s", async (_, type, cacheControl, encoding) => {
  const text = "The same words again. ".repeat(100);
  expect(await sent(new Response(text, { headers: { "content-type": type, ...(cacheControl && { "cache-control": cacheControl }) } }))).toEqual({ encoding, text });
});
