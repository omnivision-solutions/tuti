import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { prisma } from "@tuti/db";
import { handlers, linkCheck, linkChecksSettled } from "@tuti/jobs";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { createProject, signUp, type TestUser } from "@/test/helpers";

import { checkDocsLinks, getBrokenLinks } from "./operations/docs-insights";

/**
 * How the link check asks for outside pages (docs/plan.md, BL1): its pace, its hosts at once, one request per page, redirects,
 * and what counts as gone. Pages come from a server here that records what it's asked, at host names (`hosta.test`, …) that
 * all lead to it, told apart by the Host header; this machine's addresses (127.x) stand in for the public internet, so the guard against private addresses runs as in production (WEBHOOK_ALLOW_PRIVATE_URLS
 * unset): 10.x, 169.254.x and the rest are still refused.
 */

vi.mock("node:dns", async (importOriginal) => {
  const dns = await importOriginal<typeof import("node:dns")>();
  return {
    ...dns,
    lookup: (host: string, options: unknown, callback: (error: Error | null, ...rest: unknown[]) => void) =>
      host === "internal.acme.test"
        ? callback(null, [{ address: "10.0.0.5", family: 4 }])
        : /^host[a-z0-9]+\.test$/.test(host)
          ? void lookupAnswered(host).then(() => callback(null, [{ address: "127.0.0.1", family: 4 }]))
          : (dns.lookup as (...args: unknown[]) => void)(host, options, callback),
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

/** What a host name's lookup waits for; the lookups under way now, and the most at once. */
let lookupHeld: (host: string) => boolean = () => false;
let lookups = 0;
let mostLookups = 0;
const lookupAnswered = async (host: string) => {
  mostLookups = Math.max(mostLookups, ++lookups);
  do {
    await new Promise((resolve) => setImmediate(resolve));
  } while (lookupHeld(host));
  lookups--;
};
/** What each path answers: a status (and where it redirects), per method; "hold": a 200, once `release` lets the held ones go. */
type Answer = { status: number; location?: string } | "hold";
let routes: Record<string, Answer | { HEAD: Answer; GET: Answer }> = {};
/** What the server was asked, in order (`<METHOD> <host><path>`), with the check's waits between. */
let events: string[] = [];
/** Requests held now, the most held at once, and how many held let them all go (and later ones answer straight away). */
let held: ServerResponse[] = [];
let mostHeld = 0;
let releaseAt = Infinity;
let released = false;
/** Called when a request is held. */
let onHeld = () => {};
function release() {
  released = true;
  held.splice(0).forEach((response) => response.writeHead(200).end());
}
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
    if (answer === "hold" && !released) {
      held.push(response);
      mostHeld = Math.max(mostHeld, held.length);
      onHeld();
      if (held.length >= releaseAt) {
        release();
      }
      return;
    }
    if (answer === "hold") {
      response.writeHead(200).end();
      return;
    }
    response.writeHead(answer.status, answer.location ? { location: answer.location } : {}).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});
beforeEach(async () => {
  vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "");
  Object.assign(linkCheck, { paceMs: 0, wait: async () => {} });
  [routes, events, held, mostHeld, releaseAt, released, onHeld] = [{}, [], [], 0, Infinity, false, () => {}];
  [lookupHeld, lookups, mostLookups] = [() => false, 0, 0];
  owner = await signUp("Owner");
  project = await createProject(owner);
});
afterEach(async () => {
  release();
  await linkChecksSettled();
  Object.assign(linkCheck, kept);
  vi.restoreAllMocks();
  server.closeAllConnections();
});

const at = (path: string, host = "hosta.test") => `http://${host}:${port}${path}`;
const as = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
/** "Check now", and the check it started (inline, it goes on after the call returns) to its end. */
async function check() {
  await call(checkDocsLinks, as(), {});
  await linkChecksSettled();
}
const listed = async () => (await call(getBrokenLinks, as(), {})).links.map(({ url, status }) => ({ url, status }));

async function article(slug: string, links: string[]) {
  const content = { type: "doc", content: links.map((href) => ({ type: "paragraph", content: [{ type: "text", text: "a link", marks: [{ type: "link", attrs: { href } }] }] })) };
  return prisma.article.create({ data: { projectId: project.id, slug, title: slug, content, publishedAt: new Date() } });
}

test("a host's pages are asked for one after another, a pace apart; another host's don't wait for them", async () => {
  routes = { "/a": { status: 200 }, "/b": { status: 200 }, "/c": { status: 200 } };
  Object.assign(linkCheck, { paceMs: 1_000, wait: async (ms: number) => void events.push(`wait ${ms}`) });
  await article("guide", [at("/a"), at("/b"), at("/c", "hostb.test")]);
  await check();
  expect(events.filter((event) => !event.includes("hostb.test"))).toEqual(["HEAD hosta.test/a", "wait 1000", "HEAD hosta.test/b"]);
  expect(events).toContain("HEAD hostb.test/c");
});

test("at most 20 hosts are asked at once", async () => {
  // Held till twenty are: then answered, and the last host's turn comes.
  routes = { "/held": "hold" };
  releaseAt = 20;
  // Each page's start reads the clock (its time limit) before it's asked, and the run twice before them: when twenty are held,
  // how many the check has started (one more host started at once would have read it too).
  let reads = 0;
  let startedWhenHeld = 0;
  linkCheck.now = () => (reads++, Date.now());
  onHeld = () => void (held.length === 20 && (startedWhenHeld = reads - 2));
  const hosts = Array.from({ length: 21 }, (_, i) => `host${String(i + 1).padStart(2, "0")}.test`);
  await article("guide", hosts.map((host) => at("/held", host)));
  await check();
  expect(startedWhenHeld).toBe(20);
  expect(mostHeld).toBe(20);
  expect(events.slice(0, 20).sort()).toEqual(hosts.slice(0, 20).map((host) => `HEAD ${host}/held`));
  expect(events[20]).toBe("HEAD host21.test/held");
});

test("a host other sites' pages redirect to is asked one request at a time too", async () => {
  const moved = { status: 301, location: at("/held", "hostz.test") };
  routes = { "/moved": moved, "/held": "hold" };
  // Requests started (each sets its time limit as it's sent), and redirects read (a location, against its page's address).
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const parse = URL.parse.bind(URL);
  let started = 0;
  let read = 0;
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => (ms === linkCheck.timeoutMs && started++, timeout(ms)));
  vi.spyOn(URL, "parse").mockImplementation((url, base) => (base && read++, parse(url, base)));
  // hostz's name is found by the time a request to it is held: once every redirect is read, its page needs no I/O to be sent,
  // so a turn of the event loop later all those let through have started.
  const startedByEach: number[] = [];
  onHeld = () => {
    const response = held.pop()!;
    const answer = () => {
      startedByEach.push(started);
      response.writeHead(200).end();
    };
    const wait = () => void setImmediate(read < 3 ? wait : answer);
    wait();
  };
  await article("guide", [at("/moved"), at("/moved", "hostb.test"), at("/moved", "hostc.test"), at("/held", "hostz.test")]);
  await check();
  // The three redirects' own, and hostz's one more each time the one before is answered.
  expect(startedByEach).toEqual([4, 5, 6, 7]);
});

test("a page's time to answer starts once its site's name is looked up, so a slow name doesn't use it up", async () => {
  routes = { "/a": { status: 200 } };
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    if (ms === linkCheck.timeoutMs) {
      events.push(`time starts, ${lookups} lookups under way, ${mostLookups} done`);
    }
    return timeout(ms);
  });
  await article("guide", [at("/a")]);
  await check();
  expect(events).toEqual(["time starts, 0 lookups under way, 1 done", "HEAD hosta.test/a"]);
});

/** The run's time to ask ends when `over` is aborted, not by the clock. */
function endedByHand() {
  const over = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  linkCheck.now = () => 0;
  return { over, limits: vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => (ms === linkCheck.budgetMs ? over.signal : timeout(ms))) };
}

test("a page waiting for its turn at a site once the run's time is up waits for the next run and isn't broken", async () => {
  const { over } = endedByHand();
  routes = { "/moved": { status: 302, location: at("/gone", "hostz.test") }, "/held": "hold" };
  // The redirect read, its page waits for hostz's own, still held: the time ends then, and only after it is hostz free.
  const parse = URL.parse.bind(URL);
  vi.spyOn(URL, "parse").mockImplementation((url, base) => {
    if (String(url).endsWith("/gone")) {
      setImmediate(() => (over.abort(), setImmediate(release)));
    }
    return parse(url, base);
  });
  // hosta's name is found once hostz's page is held.
  lookupHeld = (host) => host === "hosta.test" && held.length === 0;
  await article("guide", [at("/moved"), at("/held", "hostz.test")]);
  await check();
  expect(events).toEqual(["HEAD hostz.test/held", "HEAD hosta.test/moved"]);
  expect(await prisma.brokenLink.count({ where: { projectId: project.id } })).toBe(0);
});

test("a page still waiting for its site's name once the run's time is up, or redirected to another by then, waits for the next run and isn't broken", async () => {
  const { over, limits } = endedByHand();
  routes = { "/late": "hold", "/slow": { status: 200 } };
  lookupHeld = (host) => host === "hostb.test" && !over.signal.aborted;
  // The time's up while the first page is asked: it's answered with a redirect to a site not looked up yet.
  onHeld = () => {
    over.abort();
    held.pop()!.writeHead(302, { location: at("/there", "hostc.test") }).end();
  };
  await article("guide", [at("/late"), at("/slow", "hostb.test")]);
  await check();
  expect(events).toEqual(["HEAD hosta.test/late"]);
  expect(await prisma.brokenLink.count({ where: { projectId: project.id } })).toBe(0);

  limits.mockRestore();
  [events, routes] = [[], { "/late": { status: 200 }, "/slow": { status: 200 } }];
  await check();
  expect(events.sort()).toEqual(["HEAD hosta.test/late", "HEAD hostb.test/slow"]);
});

test("names are looked up two at a time, whichever projects' checks ask, so a webhook's isn't kept waiting behind twenty", async () => {
  const other = await createProject(owner);
  const hosts = (prefix: string) => [1, 2, 3, 4].map((n) => at("/a", `host${prefix}${n}.test`));
  await article("guide", hosts("a"));
  await prisma.article.updateMany({ where: { id: (await article("other", hosts("b"))).id }, data: { projectId: other.id } });
  // No name is found till both runs have got to all their hosts: each reads the clock twice, then once for each.
  let reads = 0;
  linkCheck.now = () => (reads++, Date.now());
  lookupHeld = () => reads < 12;
  const claimedAt = new Date();
  await prisma.linkCheck.createMany({ data: [project, other].map(({ id }) => ({ projectId: id, runningSince: claimedAt })) });
  const quiet = { info: () => {}, warn: () => {} };
  await Promise.all([project, other].map(({ id }) => handlers.checkLinks({ projectId: id, claimedAt: claimedAt.toISOString() }, quiet)));
  // Each asked with HEAD, then GET (a 404).
  expect(events).toHaveLength(16);
  expect(mostLookups).toBe(2);
});

test("“Check now” returns while the check goes on (inline), saying a check is running", async () => {
  routes = { "/held": "hold" };
  const asked = new Promise<void>((resolve) => (onHeld = resolve));
  await article("guide", [at("/held")]);
  expect(await call(checkDocsLinks, as(), {})).toEqual({ started: true });
  await asked;
  expect(await call(getBrokenLinks, as(), {})).toMatchObject({ checking: true });

  release();
  await linkChecksSettled();
  expect(await call(getBrokenLinks, as(), {})).toMatchObject({ checking: false, checkedAt: expect.any(String) });
});

test("a run cut short goes on from the first page it didn't ask for, though it asked another host's after it", async () => {
  routes = { "/a1": { status: 200 }, "/a2": { status: 200 }, "/b1": { status: 200 } };
  // Out of time once a host's first page is answered: hosta's second waits; hostb's first, already asked, is answered.
  let clock = 0;
  Object.assign(linkCheck, { now: () => clock, paceMs: 1, wait: async () => void (clock += linkCheck.budgetMs) });
  await article("guide", [at("/a1"), at("/a2"), at("/b1", "hostb.test")]);
  await check();
  expect(events.sort()).toEqual(["HEAD hosta.test/a1", "HEAD hostb.test/b1"]);

  events = [];
  Object.assign(linkCheck, { maxUrls: 1, wait: async () => {} });
  await check();
  expect(events).toEqual(["HEAD hosta.test/a2"]);
});

test("a page is asked for once a run, however many articles link it and to whichever heading", async () => {
  routes = { "/same": { status: 200 } };
  await article("guide", [at("/same"), at("/same#setup")]);
  await article("other", [at("/same#billing")]);
  await check();
  expect(events).toEqual(["HEAD hosta.test/same"]);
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
  expect(events.filter((event) => event.endsWith("/get-only"))).toEqual(["HEAD hosta.test/get-only", "GET hosta.test/get-only", "HEAD hosta.test/get-only", "GET hosta.test/get-only"]);
});
