import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";

import { AwsClient } from "aws4fetch";

import { type Config, config } from "./config";

/**
 * Media storage: any S3-compatible bucket (R2 on tuti.so), set up with `MEDIA_*`
 * env vars. The bucket is private: browsers upload to it and load files from it
 * only with presigned URLs, on the storage's own host, which never gets Tuti's
 * session cookies.
 */
export type MediaStorage = {
  /** A URL the browser can PUT exactly this file to (type and size are part of the signature). */
  presignPut(key: string, file: { contentType: string; size: number }, expiresInSeconds?: number): Promise<string>;
  /** The object's size, or null if it isn't there. */
  head(key: string): Promise<{ size: number } | null>;
  /** The object's bytes, at most `maxBytes` of them when given (a ranged GET). */
  get(key: string, maxBytes?: number): Promise<Uint8Array>;
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  /** `put` of a file on disk, streamed (a video: never whole in memory); `signal` cuts it off, retries and all. */
  putFile(key: string, path: string, contentType: string, signal?: AbortSignal): Promise<void>;
  /** Copies an object within the bucket (the storage does it: the bytes never pass through here), as this type. */
  copy(from: string, to: string, contentType: string): Promise<void>;
  delete(key: string): Promise<void>;
  /**
   * Deletes these keys, a thousand a request (S3's DeleteObjects): one already gone is no error. The error it throws has
   * the `keys` that request couldn't delete, where the storage named them (the rest of its keys are gone).
   */
  deleteMany(keys: string[]): Promise<void>;
  /** Every key under `prefix` (S3's ListObjectsV2, a page at a time). */
  list(prefix: string): Promise<string[]>;
  /**
   * A URL that reads the file for a while (see SIGNED_WINDOW_SECONDS). With `download`, the browser
   * saves it under that name instead of showing it (any file someone sent: never rendered on the host). `lasts`: for at
   * least this many seconds after it's made, not the usual window (VIDEO_URL_SECONDS).
   */
  signedUrl(key: string, now?: number, download?: string, lasts?: number): Promise<string>;
};

const SETTINGS = ["MEDIA_S3_ENDPOINT", "MEDIA_S3_BUCKET", "MEDIA_S3_ACCESS_KEY_ID", "MEDIA_S3_SECRET_ACCESS_KEY"] as const;

/**
 * Read URLs are signed as of the start of the current window and work for two, so
 * a page gets the same URL (which browsers can cache) all window long, and every
 * URL stops working within two windows: that's how long access lasts after someone
 * loses it (content hidden or deleted, a portal made private, a reader removed).
 */
export const SIGNED_WINDOW_SECONDS = 60 * 60;
/**
 * How long a page's URL for an uploaded video works at least: a player asks for more of it whenever it's played or
 * sought, for as long as the page is open, so a window's URL isn't enough. Losing access to the page takes effect for
 * its videos within this and a window.
 */
export const VIDEO_URL_SECONDS = 24 * 60 * 60;
/** Only the reader's browser may keep a file, and not past a window: no shared cache serves it after its URL expires. */
const PRIVATE_CACHE = `private, max-age=${SIGNED_WINDOW_SECONDS}`;

/** One of the upload limits (the config file's media section), in bytes: the largest of a kind, or all of a project's (`projectQuota`). */
export function mediaLimit(kind: keyof Config["media"]["maxMb"] | "projectQuota"): number {
  const { maxMb, projectQuotaMb } = config().media;
  return (kind === "projectQuota" ? projectQuotaMb : maxMb[kind]) * 1024 * 1024;
}

/** The configured storage, or null when uploads aren't set up on this server. */
export function mediaStorage(): MediaStorage | null {
  const env = process.env;
  if (SETTINGS.some((name) => !env[name])) {
    return null;
  }
  const client = new AwsClient({
    accessKeyId: env.MEDIA_S3_ACCESS_KEY_ID!,
    secretAccessKey: env.MEDIA_S3_SECRET_ACCESS_KEY!,
    service: "s3",
    region: env.MEDIA_S3_REGION || "auto",
    // A few quick retries on 5xx (the default is 10, with backoff).
    retries: 3,
  });
  // Path-style URLs work with R2, S3 and local stand-ins alike.
  const bucketUrl = `${env.MEDIA_S3_ENDPOINT!.replace(/\/$/, "")}/${env.MEDIA_S3_BUCKET}`;
  const objectUrl = (key: string) => `${bucketUrl}/${key.split("/").map(encodeURIComponent).join("/")}`;

  const send = async (key: string, init: RequestInit, okStatuses = [200]) => {
    const response = await client.fetch(objectUrl(key), init);
    if (!okStatuses.includes(response.status)) {
      throw new Error(`Storage ${init.method ?? "GET"} ${key} failed with ${response.status}`);
    }
    return response;
  };

  return {
    async presignPut(key, { contentType, size }, expiresInSeconds = 600) {
      const url = new URL(objectUrl(key));
      url.searchParams.set("X-Amz-Expires", String(expiresInSeconds));
      const signed = await client.sign(url.href, {
        method: "PUT",
        headers: { "content-type": contentType, "content-length": String(size) },
        aws: { signQuery: true, allHeaders: true },
      });
      return signed.url;
    },
    async head(key) {
      const response = await send(key, { method: "HEAD" }, [200, 404]);
      return response.status === 404 ? null : { size: Number(response.headers.get("content-length")) };
    },
    async get(key, maxBytes) {
      const range = maxBytes ? { headers: { range: `bytes=0-${maxBytes - 1}` } } : {};
      return new Uint8Array(await (await send(key, { method: "GET", ...range }, [200, 206])).arrayBuffer());
    },
    async put(key, body, contentType) {
      await send(key, {
        method: "PUT",
        body: body as RequestInit["body"],
        // Its own length: Next's fetch sends a request's body on as a stream of unknown length (inside a request,
        // it rebuilds the Request: next/dist/server/lib/patch-fetch.js), and without one the PUT goes out chunked, which
        // S3 and R2 refuse.
        headers: { "content-type": contentType, "cache-control": PRIVATE_CACHE, "content-length": String(body.byteLength) },
      });
    },
    async putFile(key, path, contentType, signal) {
      const { size } = await stat(path);
      // The client's own retries would resend a stream the first try used up: each try here signs and sends a fresh one
      // (as many tries as the client's, on the same answers: 5xx and 429).
      for (let attempt = 0; ; attempt++) {
        signal?.throwIfAborted();
        const request = await client.sign(objectUrl(key), {
          method: "PUT",
          signal,
          body: Readable.toWeb(createReadStream(path)) as RequestInit["body"],
          // A stream isn't hashed for the signature: its length is signed instead.
          headers: { "content-type": contentType, "cache-control": PRIVATE_CACHE, "content-length": String(size), "x-amz-content-sha256": "UNSIGNED-PAYLOAD" },
        });
        const response = await fetch(request);
        await response.body?.cancel();
        if (response.status === 200) {
          return;
        }
        if (attempt >= client.retries || (response.status < 500 && response.status !== 429)) {
          throw new Error(`Storage PUT ${key} failed with ${response.status}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 50 * 2 ** attempt));
      }
    },
    async copy(from, to, contentType) {
      await send(to, {
        method: "PUT",
        headers: {
          "x-amz-copy-source": `/${env.MEDIA_S3_BUCKET}/${from.split("/").map(encodeURIComponent).join("/")}`,
          "x-amz-metadata-directive": "REPLACE",
          "content-type": contentType,
          "cache-control": PRIVATE_CACHE,
        },
      });
    },
    async delete(key) {
      await send(key, { method: "DELETE" }, [200, 204, 404]);
    },
    async deleteMany(keys) {
      for (let at = 0; at < keys.length; at += 1000) {
        const objects = keys.slice(at, at + 1000).map((key) => `<Object><Key>${xmlEscape(key)}</Key></Object>`);
        const body = `<Delete><Quiet>true</Quiet>${objects.join("")}</Delete>`;
        // S3 wants the body's MD5 on a DeleteObjects.
        const response = await client.fetch(`${bucketUrl}?delete`, { method: "POST", body, headers: { "content-md5": createHash("md5").update(body).digest("base64") } });
        const answer = await response.text();
        // Quiet: it lists only the keys it couldn't delete, each as an <Error>.
        if (response.status !== 200 || answer.includes("<Error>")) {
          const named = new Set([...answer.matchAll(/<Key>([^<]*)<\/Key>/g)].map(([, key]) => xmlUnescape(key!)));
          const left = keys.slice(at, at + 1000).filter((key) => named.has(key));
          throw Object.assign(new Error(`Storage DeleteObjects failed with ${response.status}: ${answer.slice(0, 300)}`), {
            // Only where every one it named is one of these: an answer that can't be told apart says nothing of the rest.
            keys: response.status === 200 && left.length > 0 && left.length === (answer.match(/<Error>/g) ?? []).length ? left : undefined,
          });
        }
      }
    },
    async list(prefix) {
      const keys: string[] = [];
      for (let token: string | undefined; ; ) {
        const url = new URL(bucketUrl);
        url.searchParams.set("list-type", "2");
        url.searchParams.set("prefix", prefix);
        if (token) {
          url.searchParams.set("continuation-token", token);
        }
        const response = await client.fetch(url.href, { method: "GET" });
        const page = await response.text();
        if (response.status !== 200) {
          throw new Error(`Storage ListObjectsV2 ${prefix} failed with ${response.status}`);
        }
        keys.push(...[...page.matchAll(/<Key>([^<]*)<\/Key>/g)].map(([, key]) => xmlUnescape(key!)));
        token = /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(page)?.[1];
        if (!token) {
          return keys;
        }
        token = xmlUnescape(token);
      }
    },
    async signedUrl(key, now = Date.now(), download, lasts = SIGNED_WINDOW_SECONDS) {
      const windowStart = new Date(now - (now % (SIGNED_WINDOW_SECONDS * 1000)));
      const url = new URL(objectUrl(key));
      // From the window's start: at least `lasts` from now, and the same URL all window.
      url.searchParams.set("X-Amz-Expires", String(SIGNED_WINDOW_SECONDS + lasts));
      if (download) {
        // Signed with the rest, so it can't be changed: saved, as this name, with no type to render as.
        url.searchParams.set("response-content-disposition", `attachment; filename*=UTF-8''${encodeExtValue(download)}`);
        url.searchParams.set("response-content-type", "application/octet-stream");
      }
      // 20261022T130000Z
      const datetime = windowStart.toISOString().replace(/[:-]|\.\d{3}/g, "");
      return (await client.sign(url.href, { method: "GET", aws: { signQuery: true, datetime } })).url;
    },
  };
}

const XML: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
const xmlEscape = (text: string) => text.replace(/[&<>"']/g, (c) => XML[c]!);
const xmlUnescape = (text: string) => text.replace(/&(amp|lt|gt|quot|apos);/g, (entity) => Object.keys(XML).find((c) => XML[c] === entity)!);

/** A name as RFC 8187 has it in `filename*`: percent-encoded, `'()*` too (encodeURIComponent leaves them, and a `'` ends the value). */
const encodeExtValue = (name: string) => encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
