import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export type DeBounceFake = {
  /** For DEBOUNCE_URL. */
  env: { DEBOUNCE_URL: string };
  /** Domains it answers disposable for; every other is not. */
  disposable: Set<string>;
  /** Answers this status instead, until set back to null. */
  fail: number | null;
  /** Stops answering (DeBounce accepting the connection and hanging): before its headers, or after them, within the body; until set back to null. */
  hang: "headers" | "body" | null;
  /** Every `email` asked about, in order. */
  asked: string[];
  close(): Promise<void>;
};

/** A local stand-in for DeBounce's free disposable check: `GET /?email=<address or domain>` → `{"disposable":"true"|"false"}`. */
export async function startDeBounceFake(): Promise<DeBounceFake> {
  const server = createServer((req, res) => {
    const email = new URL(req.url ?? "/", "http://fake").searchParams.get("email") ?? "";
    fake.asked.push(email);
    if (fake.hang === "headers") {
      return;
    }
    if (fake.hang === "body") {
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"disposable":');
      return;
    }
    if (fake.fail) {
      res.writeHead(fake.fail).end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ disposable: String(fake.disposable.has(email.slice(email.lastIndexOf("@") + 1))) }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const fake: DeBounceFake = {
    env: { DEBOUNCE_URL: `http://127.0.0.1:${port}` },
    disposable: new Set(),
    fail: null,
    hang: null,
    asked: [],
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
  return fake;
}
