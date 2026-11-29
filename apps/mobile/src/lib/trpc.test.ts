import superjson from "superjson";
import { describe, expect, it, vi } from "vitest";

import { createTrpc } from "./trpc";

/** A tRPC answer, as /api/trpc sends it (superjson). */
const answer = (status: number, body: unknown) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

describe("the tRPC client", () => {
  it("calls /api/trpc as the teammate (their token, with Tuti-Client), with no cookie jar", async () => {
    const fetch = answer(200, { result: { data: superjson.serialize({ id: "device-1" }) } });
    const signedOut = vi.fn();
    const trpc = createTrpc({ server: "https://tuti.example.com", token: "token-1" }, signedOut, fetch);
    await trpc.devices.register.mutate({ project: "acme", deviceId: "device-1", token: "ExponentPushToken[x]", platform: "ios" });
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("https://tuti.example.com/api/trpc/devices.register");
    const headers = new Headers(init!.headers);
    expect([headers.get("authorization"), headers.get("tuti-client"), init!.credentials]).toEqual(["Bearer token-1", "mobile", "omit"]);
    expect(JSON.parse(String(init!.body))).toEqual(superjson.serialize({ project: "acme", deviceId: "device-1", token: "ExponentPushToken[x]", platform: "ios" }));
    expect(signedOut).not.toHaveBeenCalled();
  });

  it("signs out here once the server says the session's over (401)", async () => {
    const signedOut = vi.fn();
    const trpc = createTrpc({ server: "https://tuti.example.com", token: "gone" }, signedOut, answer(401, { error: { json: { message: "Sign in again", code: -32001, data: { code: "UNAUTHORIZED", httpStatus: 401 } } } }));
    await expect(trpc.devices.register.mutate({ project: "acme", deviceId: "d", token: "t", platform: "ios" })).rejects.toThrow("Sign in again");
    expect(signedOut).toHaveBeenCalledOnce();
  });

  it("keeps the session on any other refusal: a rate limit (429) or a refusal (403) only fails the call", async () => {
    const signedOut = vi.fn();
    for (const [status, code] of [[429, "TOO_MANY_REQUESTS"], [403, "FORBIDDEN"]] as const) {
      const trpc = createTrpc({ server: "https://tuti.example.com", token: "token-1" }, signedOut, answer(status, { error: { json: { message: "Not now", code: -32029, data: { code, httpStatus: status } } } }));
      await expect(trpc.devices.register.mutate({ project: "acme", deviceId: "d", token: "t", platform: "ios" })).rejects.toThrow("Not now");
    }
    expect(signedOut).not.toHaveBeenCalled();
  });
});
