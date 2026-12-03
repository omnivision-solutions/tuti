import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { prisma } from "@tuti/db";
import { linkCheck } from "@tuti/jobs";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { createProject, signUp, type TestUser } from "@/test/helpers";

import { checkDocsLinks, getBrokenLinks } from "./operations/docs-insights";

/**
 * How the link check asks for outside pages (docs/plan.md, BL1): its pace, its hosts at once, one request per page, redirects,
 * and what counts as gone. Pages come from a server here that records what it's asked; this machine's addresses (127.x) stand
 * in for the public internet, so the guard against private addresses runs as in production (WEBHOOK_ALLOW_PRIVATE_URLS
 * unset): 10.x, 169.254.x and the rest are still refused.
 */

vi.mock("node:dns", async (importOriginal) => {
  const dns = await importOriginal<typeof import("node:dns")>();
  return {
    ...dns,
    lookup: (host: string, options: unknown, callback: (error: Error | null, ...rest: unknown[]) => void) =>
      host === "internal.acme.test" ? callback(null, [{ address: "10.0.0.5", family: 4 }]) : (dns.lookup as (...args: unknown[]) => void)(host, options, callback),
  };
});
vi.mock("@tuti/shared/webhook-url", async (importOriginal) => {
  const real = await importOriginal<typeof import("@tuti/shared/webhook-url")>();
  const { lookup } = await import("node:dns");
  const isPrivate = (address: string) => !address.startsWith("127.") && real.isPrivate(address);
  return {
    ...real,
    isPrivate,
    // As the real one, with 127.x public.
    publicOnlyLookup: (host: string, options: { all?: boolean }, callback: (error: Error | null, ...rest: unknown[]) => void) =>
      lookup(host, { ...options, all: true }, (error, addresses) => {
        if (error) {
          return callback(error, "", 0);
        }
        if (addresses.some((a) => isPrivate(a.address))) {
          return callback(Object.assign(new Error("private"), { code: "EPRIVATE" }), "", 0);
        }
        return options.all ? callback(null, addresses) : callback(null, addresses[0]!.address, addresses[0]!.family);
      }),
  };
});

/** What each path answers: a status (and where it redirects), per method; "hold": never. */
type Answer = { status: number; location?: string } | "hold";
let routes: Record<string, Answer | { HEAD: Answer; GET: Answer }> = {};
/** What the server was asked, in order (`<METHOD> <host><path>`), with the check's waits between. */
let events: string[] = [];
let [inFlight, mostInFlight] = [0, 0];
let server: Server;
let port: number;
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
const kept = { ...linkCheck };

beforeAll(async () => {
  server = createServer((request, response) => {
    const url = new URL(request.url!, "http://x");
    events.push(`${request.method} ${request.headers.host!.split(":")[0]}${url.pathname}`);
    const route = routes[url.pathname] ?? { status: 404 };
    const answer = typeof route === "object" && "HEAD" in route ? route[request.method as "HEAD" | "GET"] : route;
    if (answer === "hold") {
      inFlight++;
      mostInFlight = Math.max(mostInFlight, inFlight);
      request.socket.on("close", () => inFlight--);
      return;
    }
    response.writeHead(answer.status, answer.location ? { location: answer.location } : {}).end();
  });
  // Every interface: 127.0.0.2 and the rest are other hosts at the same server.
  await new Promise<void>((resolve) => server.listen(0, resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});
beforeEach(async () => {
  vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "");
  Object.assign(linkCheck, { paceMs: 0, wait: async () => {} });
  [routes, events, inFlight, mostInFlight] = [{}, [], 0, 0];
  owner = await signUp("Owner");
  project = await createProject(owner);
});
afterEach(() => {
  Object.assign(linkCheck, kept);
  server.closeAllConnections();
});

const at = (path: string, host = "127.0.0.1") => `http://${host}:${port}${path}`;
const as = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
const check = () => call(checkDocsLinks, as(), {});
const listed = async () => (await call(getBrokenLinks, as(), {})).links.map(({ url, status }) => ({ url, status }));

async function article(slug: string, links: string[]) {
  const content = { type: "doc", content: links.map((href) => ({ type: "paragraph", content: [{ type: "text", text: "a link", marks: [{ type: "link", attrs: { href } }] }] })) };
  return prisma.article.create({ data: { projectId: project.id, slug, title: slug, content, publishedAt: new Date() } });
}

test("a host's pages are asked for one after another, a pace apart; another host's don't wait for them", async () => {
  routes = { "/a": { status: 200 }, "/b": { status: 200 }, "/c": { status: 200 } };
  Object.assign(linkCheck, { paceMs: 1_000, wait: async (ms: number) => void events.push(`wait ${ms}`) });
  await article("guide", [at("/a"), at("/b"), at("/c", "127.0.0.2")]);
  await check();
  expect(events.filter((event) => !event.includes("127.0.0.2"))).toEqual(["HEAD 127.0.0.1/a", "wait 1000", "HEAD 127.0.0.1/b"]);
  expect(events).toContain("HEAD 127.0.0.2/c");
});

test("at most 4 hosts are asked at once", async () => {
  routes = { "/held": "hold" };
  // Each held request gets no answer: its short time runs out, and the next host's turn comes.
  linkCheck.timeoutMs = 50;
  await article("guide", [1, 2, 3, 4, 5].map((n) => at("/held", `127.0.0.${n}`)));
  await check();
  expect(events).toHaveLength(5);
  expect(mostInFlight).toBe(4);
});

test("a page is asked for once a run, however many articles link it and to whichever heading", async () => {
  routes = { "/same": { status: 200 } };
  await article("guide", [at("/same"), at("/same#setup")]);
  await article("other", [at("/same#billing")]);
  await check();
  expect(events).toEqual(["HEAD 127.0.0.1/same"]);
});

test("redirects are followed up to 3 times, never to a private address", async () => {
  routes = {
    "/r1": { status: 301, location: "/r2" },
    "/r2": { status: 302, location: "/r3" },
    "/r3": { status: 307, location: "/gone" },
    "/s1": { status: 302, location: "/s2" },
    "/s2": { status: 302, location: "/s3" },
    "/s3": { status: 302, location: "/s4" },
    "/s4": { status: 302, location: "/gone" },
    "/to-internal": { status: 302, location: `http://internal.acme.test:${port}/gone` },
    "/to-metadata": { status: 302, location: "http://169.254.169.254/latest/meta-data" },
  };
  await article("guide", [at("/r1"), at("/s1"), at("/to-internal"), at("/to-metadata")]);
  await check();
  await check();
  // Three hops to a gone page: gone. Four: not a dead end Tuti can tell. A private address: not asked, so not counted.
  expect(await listed()).toEqual([{ url: at("/r1"), status: 404 }]);
});

test("a 410 is gone, and a page that refuses HEAD is asked with GET", async () => {
  routes = {
    "/removed": { status: 410 },
    "/get-only": { HEAD: { status: 405 }, GET: { status: 200 } },
    "/get-gone": { HEAD: { status: 405 }, GET: { status: 404 } },
  };
  await article("guide", [at("/removed"), at("/get-only"), at("/get-gone")]);
  await check();
  await check();
  expect(await listed()).toEqual([
    { url: at("/get-gone"), status: 404 },
    { url: at("/removed"), status: 410 },
  ]);
  expect(events.filter((event) => event.endsWith("/get-only"))).toEqual(["HEAD 127.0.0.1/get-only", "GET 127.0.0.1/get-only", "HEAD 127.0.0.1/get-only", "GET 127.0.0.1/get-only"]);
});
