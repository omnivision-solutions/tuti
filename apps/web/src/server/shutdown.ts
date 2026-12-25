import { subscribe } from "node:diagnostics_channel";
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
export function stopPromptly(on: Pick<NodeJS.Process, "once"> = process) {
  on.once("SIGTERM", () => {
    subscribe("http.server.response.finish", (message) => (message as { socket: Socket }).socket.destroySoon());
    endStreams();
    setInterval(endStreams, 100).unref();
  });
}
