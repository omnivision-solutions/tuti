import { subscribe } from "node:diagnostics_channel";
import type { ServerResponse } from "node:http";
import type { Socket } from "node:net";

import { endStreams } from "./live";

/**
 * Lets the server exit once it's asked to stop (a deploy's SIGTERM) and has answered its requests. Next stops taking
 * connections, then waits for the open ones to close before it exits: a live stream never ends by itself, and a
 * connection whose answer ends after that stays open for its keep-alive time (start.sh's 120 s). Until the container is
 * killed, a proxy that still sends requests here gets errors. So streams end (again and again: a request in flight may
 * still open one), and each connection closes once its answer is sent. Not `server.closeIdleConnections()`: to it, an
 * answer a slow client is still downloading is idle, and gets cut.
 */
export function stopPromptly() {
  let stopping = false;
  // Answers whose headers go out from then on say `Connection: close`, so a proxy sends nothing more on a connection about to close.
  // Node asks each response as it writes them, so there's no list of open ones to keep (one pipelined behind another never says it closed).
  subscribe("http.server.request.start", (message) => {
    const { response } = message as { response: ServerResponse };
    let keepAlive = response.shouldKeepAlive;
    Object.defineProperty(response, "shouldKeepAlive", { get: () => keepAlive && !stopping, set: (value: boolean) => (keepAlive = value) });
  });
  process.once("SIGTERM", () => {
    stopping = true;
    // For those whose headers had gone out: the others' connections Node closes itself, the same way.
    subscribe("http.server.response.finish", (message) => (message as { socket: Socket }).socket.destroySoon());
    endStreams();
    setInterval(endStreams, 100).unref();
  });
}
