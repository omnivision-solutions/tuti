import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** A page a crawl returns: its address, title and main content as Markdown. */
export type FakeFirecrawlPage = { url: string; title: string; markdown: string; statusCode?: number };

export type FirecrawlFake = {
  /** For FIRECRAWL_URL and FIRECRAWL_API_KEY. */
  env: { FIRECRAWL_URL: string; FIRECRAWL_API_KEY: string };
  /** What the next crawls return (each crawl takes the list as it is when it starts). */
  pages: FakeFirecrawlPage[];
  /** How many status reads a crawl answers `scraping` before `completed`. */
  scrapingFor: number;
  /** Starting a crawl answers this status (a 5xx, 402 out of credits, 429), until set back to null. */
  failStart: number | null;
  /** Crawls end `failed` instead of `completed`. */
  failCrawls: boolean;
  /** A completed crawl's `next` (more of its data there); null by default. */
  next: string | null;
  /** Every crawl started: its request body. */
  starts: Record<string, unknown>[];
  /** Every request, `METHOD path`, in order. */
  requests: string[];
  close(): Promise<void>;
};

/**
 * A local stand-in for Firecrawl's API v2 as knowledge reads use it: `POST /v2/crawl` starts a crawl of the pages given
 * (`pages`, `limit` at most), `GET /v2/crawl/{id}` answers its status and, once completed, its pages; any request
 * without the key's `Authorization: Bearer` is refused (401).
 */
export async function startFirecrawlFake(): Promise<FirecrawlFake> {
  const key = "fc-fake-key";
  const crawls = new Map<string, { pages: FakeFirecrawlPage[]; reads: number }>();
  const fake: FirecrawlFake = {
    env: { FIRECRAWL_URL: "", FIRECRAWL_API_KEY: key },
    pages: [],
    scrapingFor: 0,
    failStart: null,
    failCrawls: false,
    next: null,
    starts: [],
    requests: [],
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) {
      body += chunk;
    }
    const json = (status: number, value: unknown) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    fake.requests.push(`${request.method} ${request.url}`);
    if (request.headers.authorization !== `Bearer ${key}`) {
      return json(401, { success: false, error: "Unauthorized" });
    }
    if (request.method === "POST" && request.url === "/v2/crawl") {
      if (fake.failStart) {
        return json(fake.failStart, { success: false, error: "Failed" });
      }
      const input = JSON.parse(body) as { limit?: number };
      fake.starts.push(input);
      const id = randomUUID();
      crawls.set(id, { pages: fake.pages.slice(0, input.limit ?? 10_000), reads: 0 });
      return json(200, { success: true, id, url: `${fake.env.FIRECRAWL_URL}/v2/crawl/${id}` });
    }
    const crawl = request.method === "GET" && request.url?.startsWith("/v2/crawl/") ? crawls.get(request.url.slice("/v2/crawl/".length)) : undefined;
    if (!crawl) {
      return json(404, { success: false, error: "Crawl not found" });
    }
    const status = crawl.reads++ < fake.scrapingFor ? "scraping" : fake.failCrawls ? "failed" : "completed";
    const data =
      status === "completed"
        ? crawl.pages.map((page) => ({ markdown: page.markdown, metadata: { title: page.title, url: page.url, sourceURL: page.url, statusCode: page.statusCode ?? 200 } }))
        : [];
    return json(200, { status, total: crawl.pages.length, completed: data.length, creditsUsed: data.length, data, next: status === "completed" ? fake.next : null });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.env.FIRECRAWL_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;
}
