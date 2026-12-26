import { once } from "node:events";
import { createServer, get, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { createGunzip, gzipSync } from "node:zlib";

// @ts-expect-error Next ships it without types.
import compression from "next/dist/compiled/compression";
import { pipeToNodeResponse } from "next/dist/server/pipe-readable";
import { expect, test } from "vitest";

import { SAME_FOR_EVERYONE } from "@/lib/portal-base";

/**
 * The bytes a page streamed in `pieces` takes through `next start`'s own way out: its compression (patches/next.patch
 * changes it), then its pipe. A piece is written only once the browser can read the one before: one held back would never come.
 */
async function bytesOf(pieces: string[], headers: Record<string, string>): Promise<number> {
  let page!: ReadableStreamDefaultController<Uint8Array>;
  const send = (n: number) => page.enqueue(new TextEncoder().encode(pieces[n]));
  const compress = compression();
  const server = createServer((request, response) => {
    compress(request, response, () => {});
    response.setHeaders(new Headers({ "content-type": "text/x-component", ...headers }));
    const body = new ReadableStream<Uint8Array>({ start: (controller) => void (page = controller) });
    void pipeToNodeResponse(body, response);
    send(0);
  }).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const [response] = (await once(get({ port, host: "127.0.0.1", headers: { "accept-encoding": "gzip" } }), "response")) as [IncomingMessage];
    expect(response.headers["content-encoding"]).toBe("gzip");
    let bytes = 0;
    response.on("data", (data: Buffer) => (bytes += data.length));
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
    return bytes;
  } finally {
    server.close();
  }
}

const everyones = { [SAME_FOR_EVERYONE.header]: SAME_FOR_EVERYONE.value };

test("a page that's the same for everyone compresses about as well streamed in pieces as in one go", async () => {
  // As React writes a page for a click: rows of the same elements and class names, different words.
  const rows = Array.from(
    { length: 100 },
    (_, n) =>
      `${n.toString(16)}:["$","li","${n}",{"className":"flex min-w-0 items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-muted","children":["$","a",null,{"href":"/help/${n}","className":"truncate font-medium text-foreground","children":"Article ${n * 7919}"}]}]\n`,
  );
  // Each flush costs a few bytes; forgetting what came before it makes this 12 times the size.
  expect(await bytesOf(rows, everyones)).toBeLessThan(3 * gzipSync(rows.join("")).length);
});

test("any other page's size doesn't say whether two of its pieces have the same words", async () => {
  // The same letters in another order: only a compression that remembers the first piece tells them apart.
  const size = (words: string, headers: Record<string, string>) => bytesOf(["1:a page's first piece says brown fox\n", `2:its second says ${words}\n`], headers);
  expect(await size("brown fox", {})).toBe(await size("xof nworb", {}));
  expect(await size("brown fox", everyones)).toBeLessThan(await size("xof nworb", everyones));
});
