import { once } from "node:events";
import { Agent, createServer, get, type IncomingMessage, type ServerResponse } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { buffer, text } from "node:stream/consumers";

import { expect, onTestFinished, test } from "vitest";

import { inboxStream } from "./live";
import { stopPromptly } from "./shutdown";

// A database test for its live streams' listener, and for a worker of its own: once stopping, every connection in it closes after its answer.
test("a server asked to stop ends its live streams, sends the answers in flight in full, tells their clients it closes the connection, then closes", async () => {
  stopPromptly();
  const server = createServer({ keepAliveTimeout: 120_000 }).listen(0, "127.0.0.1");
  const agent = new Agent({ keepAlive: true });
  onTestFinished(() => {
    agent.destroy();
    server.closeAllConnections();
  });
  await once(server, "listening");
  const at = { port: (server.address() as AddressInfo).port, host: "127.0.0.1" };
  const arrives = async () => ((await once(server, "request")) as [IncomingMessage, ServerResponse])[1];
  /** A request the server has: its response, and the answer its client gets. */
  const ask = async () => {
    const arrived = arrives();
    const answer = once(get({ ...at, agent }), "response") as Promise<[IncomingMessage]>;
    return { response: await arrived, answer };
  };
  /** One it has begun to answer. */
  const askBegun = async () => {
    const { response, answer } = await ask();
    response.flushHeaders();
    return { response, answer: (await answer)[0] };
  };
  const stream = (response: ServerResponse) =>
    Readable.fromWeb(inboxStream(new Request("http://localhost/api/live"), { wants: () => false, stillAllowed: async () => true }).body as ReadableStream).pipe(response);
  const live = await askBegun();
  stream(live.response);
  const slow = await askBegun();
  const opening = await askBegun();
  const waiting = await ask();
  const connected = once(server, "connection");
  const quiet = connect(at);
  await connected;

  // As Next does on SIGTERM, before ours: no new connections, then wait for the open ones.
  const closed = new Promise<string>((resolve) => server.close(() => resolve("closed")));
  process.emit("SIGTERM");
  expect(await text(live.answer)).toContain("event: ready");
  // A stream whose request was still being checked.
  stream(opening.response);
  expect(await text(opening.answer)).toContain("event: ready");
  // More than the sockets buffer: still on its way when the server is done writing it.
  const body = Buffer.alloc(20_000_000, "x");
  slow.response.end(body);
  expect((await buffer(slow.answer)).length).toBe(body.length);
  // One the server hadn't begun to answer, and one that comes only now, on a connection already open.
  waiting.response.end("Saved");
  const [saved] = await waiting.answer;
  expect({ connection: saved.headers.connection, body: await text(saved) }).toEqual({ connection: "close", body: "Saved" });
  const last = arrives();
  quiet.write("POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n");
  (await last).end("Saved too");
  expect(await text(quiet)).toMatch(/\r\nConnection: close\r\n[^]*Saved too/);
  expect(await closed).toBe("closed");
});
