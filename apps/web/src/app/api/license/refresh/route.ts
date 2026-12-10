import { z } from "zod";

import { refreshLicense } from "@/server/license-server";
import { readBody } from "@/server/read-body";

/**
 * Tuti's licence server: installations renew each licensed project's key here, daily (see
 * server/license-server.ts). Only on Tuti's own installation; a 404 everywhere else.
 */
const headers = { "cache-control": "no-store" };

const id = z.string().min(1).max(100);
const body = z.object({
  installation: id,
  project: id,
  token: id.nullable(),
  requestId: z.string().min(16).max(100),
  version: z.string().max(50).optional(),
  claim: id.optional(),
});

/** A refresh is a few ids: a few hundred bytes. */
const MAX_BYTES = 64 * 1024;

const MESSAGES = {
  not_licensed: "This project has no licence on this installation",
  in_use: "This licence is in use on another installation",
};

export async function POST(request: Request) {
  const raw = await readBody(request, MAX_BYTES);
  if (!raw) {
    return Response.json({ error: "too_large", message: "The request is too large" }, { status: 413, headers });
  }
  let json: unknown = null;
  try {
    json = JSON.parse(raw.toString("utf8"));
  } catch {}
  const parsed = body.safeParse(json);
  if (!parsed.success) {
    return Response.json({ error: "invalid_input", message: "Send installation, project, token and requestId" }, { status: 400, headers });
  }
  const result = await refreshLicense(parsed.data);
  if (!result) {
    return Response.json({ error: "not_found" }, { status: 404, headers });
  }
  if ("error" in result) {
    return Response.json({ error: result.error, message: MESSAGES[result.error] }, { status: 403, headers });
  }
  return Response.json({ key: result.key, token: result.token, now: result.now.toISOString() }, { headers });
}
