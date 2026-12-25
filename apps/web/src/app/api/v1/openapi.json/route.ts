import { appUrl } from "@/lib/hosts";
import { openApiSpec } from "@/server/operations/openapi";

/**
 * The spec as sent, built on the first request: converting every operation's types is slow and holds up every other
 * request. It's made of the code and APP_URL only, so it stays the same while the process runs.
 */
let kept: Uint8Array<ArrayBuffer> | undefined;

// The API's description (OpenAPI 3.1), public: it lists what the API offers, never data.
export function GET() {
  kept ??= new TextEncoder().encode(JSON.stringify(openApiSpec(`${appUrl().origin}/api/v1`)));
  return new Response(kept, {
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=300" },
  });
}
