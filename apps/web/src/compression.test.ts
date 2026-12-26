import { once } from "node:events";
import { createServer, get, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { createGunzip, gzipSync } from "node:zlib";

// @ts-expect-error Next ships it without types.
import compression from "next/dist/compiled/compression";
import { pipeToNodeResponse } from "next/dist/server/pipe-readable";
import { expect, test } from "vitest";

/** Pieces as React writes a page for a click: rows of the same elements and class names, different words. */
const pieces = Array.from(
  { length: 100 },
  (_, n) =>
    `${n.toString(16)}:["$","li","${n}",{"className":"flex min-w-0 items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-muted","children":["$","a",null,{"href":"/app/acme/inbox/${n}","className":"truncate font-medium text-foreground","children":"Conversation ${n * 7919}"}]}]\n`,
);

/** `next start`'s own way out for a page: its compression, then its pipe (patches/next.patch changes the first). */
test("a page streamed in pieces compresses about as well as in one go, and each piece arrives without waiting for the next", async () => {
  let page!: ReadableStreamDefaultController<Uint8Array>;
  const send = (n: number) => page.enqueue(new TextEncoder().encode(pieces[n]));
  const compress = compression();
  const server = createServer((request, response) => {
    compress(request, response, () => {});
    response.setHeader("content-type", "text/x-component");
    const body = new ReadableStream<Uint8Array>({ start: (controller) => void (page = controller) });
    void pipeToNodeResponse(body, response);
    send(0);
  }).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const [response] = (await once(get({ port, host: "127.0.0.1", headers: { "accept-encoding": "gzip" } }), "response")) as [IncomingMessage];
    expect(response.headers["content-encoding"]).toBe("gzip");

    let wire = 0;
    response.on("data", (data: Buffer) => (wire += data.length));
    // The next piece is written only once the browser can read the last: one held back would never come.
    let text = "";
    let sent = 1;
    for await (const data of response.pipe(createGunzip())) {
      text += String(data);
      if (text === pieces.slice(0, sent).join("")) {
        if (sent < pieces.length) send(sent++);
        else page.close();
      }
    }

    expect(text).toBe(pieces.join(""));
    // Each flush costs a few bytes; forgetting what came before it made this 12 times the size.
    expect(wire).toBeLessThan(3 * gzipSync(text).length);
  } finally {
    server.close();
  }
});
