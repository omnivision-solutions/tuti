import { EventEmitter, once } from "node:events";
import { Agent, createServer, get, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { buffer, text } from "node:stream/consumers";

import { expect, onTestFinished, test } from "vitest";

import { inboxStream } from "./live";
import { stopPromptly } from "./shutdown";

// A database test for its live streams' listener, and for a worker of its own: once stopping, every connection in it closes after its answer.
test("a server asked to stop ends its live streams, sends the answer in flight in full, then closes, though its client keeps connections open", async () => {
  const signals = new EventEmitter();
  stopPromptly(signals as never);
  const server = createServer({ keepAliveTimeout: 120_000 }).listen(0, "127.0.0.1");
  const agent = new Agent({ keepAlive: true });
  onTestFinished(() => {
    agent.destroy();
    server.closeAllConnections();
  });
  await once(server, "listening");
  /** A request its server has begun to answer: both ends of it. */
  const ask = async () => {
    const arrived = once(server, "request") as Promise<[IncomingMessage, ServerResponse]>;
    const asked = get({ port: (server.address() as AddressInfo).port, host: "127.0.0.1", agent });
    const [, response] = await arrived;
    response.flushHeaders();
    const [answer] = (await once(asked, "response")) as [IncomingMessage];
    return { response, answer };
  };
  const stream = (response: ServerResponse) =>
    Readable.fromWeb(inboxStream(new Request("http://localhost/api/live"), { wants: () => false, stillAllowed: async () => true }).body as ReadableStream).pipe(response);
  const live = await ask();
  stream(live.response);
  const slow = await ask();
  const opening = await ask();

  // As Next does on SIGTERM, before ours: no new connections, then wait for the open ones.
  const closed = new Promise<string>((resolve) => server.close(() => resolve("closed")));
  signals.emit("SIGTERM");
  expect(await text(live.answer)).toContain("event: ready");
  // A stream whose request was still being checked.
  stream(opening.response);
  expect(await text(opening.answer)).toContain("event: ready");
  // More than the sockets buffer: still on its way when the server is done writing it.
  const body = Buffer.alloc(20_000_000, "x");
  slow.response.end(body);
  expect((await buffer(slow.answer)).length).toBe(body.length);
  expect(await closed).toBe("closed");
});
