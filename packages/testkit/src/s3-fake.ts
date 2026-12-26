import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export type S3Fake = {
  /** Endpoint to use as MEDIA_S3_ENDPOINT (path-style: <url>/<bucket>/<key>). */
  url: string;
  bucket: string;
  /** Env vars that point the app at this fake. */
  env: Record<string, string>;
  /** Stored objects by key. */
  objects: Map<string, { body: Buffer; contentType: string }>;
  /** Keys whose DELETE answers 500 (and a DeleteObjects lists as an error), to test failures. */
  failDeletes: Set<string>;
  /** Set: DeleteObjects is refused, as by a storage that doesn't have it. */
  noDeleteObjects?: boolean;
  /** Keys whose PUT answers 500, to test failures. */
  failPuts: Set<string>;
  /** Runs before a GET is answered (and is waited for), with its Range header: to see it, or to change things between two requests (a race). */
  beforeGet?: (key: string, range: string | undefined) => void | Promise<void>;
  /** Runs before a PUT is stored (and is waited for): to change things while an upload is under way (a race). */
  beforePut?: (key: string) => void | Promise<void>;
  /** Runs before a HEAD is answered (and is waited for): to hold two requests at once (a race). */
  beforeHead?: (key: string) => void | Promise<void>;
  /**
   * Sees each PUT's headers as it's answered: how a file was sent (streamed with an unsigned payload, say). Returning a
   * status answers the PUT with it, storing nothing (a storage hiccup).
   */
  onPut?: (key: string, headers: Record<string, string | string[] | undefined>) => number | void;
  close(): Promise<void>;
};

/**
 * A local stand-in for S3-compatible storage: PUT (and copies), GET, HEAD and DELETE on
 * path-style URLs (reads honouring `response-content-type` and `response-content-disposition`), listing
 * keys and deleting many at once on the bucket's own URL, with CORS so browsers can upload to it. Like the real (private)
 * bucket, it refuses requests that aren't signed, presigned or with a signed header, and presigned ones
 * past their expiry (by the clock as it is in tests); signatures themselves aren't checked.
 */
export async function startS3Fake(bucket = "tuti-media-test"): Promise<S3Fake> {
  const objects = new Map<string, { body: Buffer; contentType: string }>();
  const failDeletes = new Set<string>();
  const failPuts = new Set<string>();

  // Filled in once the server listens; its handler reads `beforeGet` from it.
  const fake = {} as S3Fake;
  const server = createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, PUT, HEAD, DELETE");
    // Whatever the browser asks for (journeys add headers of their own, like x-forwarded-for).
    res.setHeader("Access-Control-Allow-Headers", req.headers["access-control-request-headers"] ?? "content-type");
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://fake");
    if (!url.searchParams.has("X-Amz-Signature") && !req.headers.authorization) {
      res.writeHead(403).end();
      return;
    }
    const signedAt = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(url.searchParams.get("X-Amz-Date") ?? "");
    if (signedAt && url.searchParams.has("X-Amz-Expires")) {
      const [, y, mo, d, h, mi, s] = signedAt.map(Number);
      if (Date.now() > Date.UTC(y!, mo! - 1, d, h, mi, s) + Number(url.searchParams.get("X-Amz-Expires")) * 1000) {
        res.writeHead(403).end();
        return;
      }
    }
    const path = decodeURIComponent(url.pathname);
    // The bucket's own: listing keys (ListObjectsV2, a thousand a page, as S3) and deleting many (DeleteObjects, at most a thousand, as S3).
    if (path === `/${bucket}`) {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
          const under = url.searchParams.get("prefix") ?? "";
          // The page after the token's key (the last key of the page before).
          const after = url.searchParams.get("continuation-token") ?? "";
          const found = [...objects.keys()].filter((key) => key.startsWith(under) && key > after).sort();
          const page = found.slice(0, 1000);
          const next = found.length > page.length ? `<NextContinuationToken>${xml(page.at(-1)!)}</NextContinuationToken>` : "";
          res.writeHead(200, { "Content-Type": "application/xml" }).end(`<ListBucketResult><IsTruncated>${!!next}</IsTruncated>${page.map((key) => `<Contents><Key>${xml(key)}</Key></Contents>`).join("")}${next}</ListBucketResult>`);
          return;
        }
        if (req.method === "POST" && url.searchParams.has("delete") && !fake.noDeleteObjects) {
          const keys = [...Buffer.concat(chunks).toString().matchAll(/<Key>([^<]*)<\/Key>/g)].map(([, key]) => key!.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
          if (keys.length > 1000) {
            res.writeHead(400, { "Content-Type": "application/xml" }).end("<Error><Code>MalformedXML</Code></Error>");
            return;
          }
          const failed = keys.filter((key) => failDeletes.has(key));
          for (const key of keys.filter((key) => !failDeletes.has(key))) {
            objects.delete(key);
          }
          res.writeHead(200, { "Content-Type": "application/xml" }).end(`<DeleteResult>${failed.map((key) => `<Error><Key>${xml(key)}</Key><Code>InternalError</Code></Error>`).join("")}</DeleteResult>`);
          return;
        }
        res.writeHead(405).end();
      });
      return;
    }
    const prefix = `/${bucket}/`;
    if (!path.startsWith(prefix)) {
      res.writeHead(404).end();
      return;
    }
    const key = path.slice(prefix.length);

    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", async () => {
      if (req.method === "GET") {
        await fake.beforeGet?.(key, req.headers.range);
      }
      if (req.method === "HEAD") {
        await fake.beforeHead?.(key);
      }
      if (req.method === "PUT") {
        await fake.beforePut?.(key);
      }
      const object = objects.get(key);
      switch (req.method) {
        case "PUT":
          // As S3 and R2: a PUT says its length up front, or it's refused (no chunked uploads).
          if (req.headers["content-length"] === undefined) {
            res.writeHead(411).end();
            return;
          }
          const status = fake.onPut?.(key, req.headers);
          if (status) {
            res.writeHead(status).end();
            return;
          }
          if (failPuts.has(key)) {
            res.writeHead(500).end();
            return;
          }
          // A copy (CopyObject) takes the source's bytes, as the type given.
          const source = req.headers["x-amz-copy-source"];
          const copied = typeof source === "string" ? objects.get(decodeURIComponent(source).slice(prefix.length)) : undefined;
          if (typeof source === "string" && !copied) {
            res.writeHead(404).end();
            return;
          }
          objects.set(key, { body: copied?.body ?? Buffer.concat(chunks), contentType: req.headers["content-type"] ?? "" });
          res.writeHead(200).end();
          return;
        case "GET":
        case "HEAD":
          if (!object) {
            res.writeHead(404).end();
            return;
          }
          // A ranged GET (`bytes=0-<last>`) gets the start of the object, as S3 answers one.
          const last = /^bytes=0-(\d+)$/.exec(req.headers.range ?? "")?.[1];
          const body = last === undefined ? object.body : object.body.subarray(0, Number(last) + 1);
          // Presigned reads may override the type and disposition, as S3's `response-*` parameters do.
          res.writeHead(last === undefined ? 200 : 206, {
            "Content-Type": url.searchParams.get("response-content-type") ?? object.contentType,
            "Content-Length": req.method === "GET" ? body.length : object.body.length,
            ...(url.searchParams.has("response-content-disposition") && {
              "Content-Disposition": url.searchParams.get("response-content-disposition")!,
            }),
          });
          res.end(req.method === "GET" ? body : undefined);
          return;
        case "DELETE":
          if (failDeletes.has(key)) {
            res.writeHead(500).end();
            return;
          }
          objects.delete(key);
          res.writeHead(204).end();
          return;
        default:
          res.writeHead(405).end();
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(fake, {
    url,
    bucket,
    objects,
    failDeletes,
    failPuts,
    env: {
      MEDIA_S3_ENDPOINT: url,
      MEDIA_S3_BUCKET: bucket,
      MEDIA_S3_ACCESS_KEY_ID: "test-access-key",
      MEDIA_S3_SECRET_ACCESS_KEY: "test-secret-key",
    },
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  });
  return fake;
}
