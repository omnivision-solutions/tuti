import superjson, { serialize } from "superjson";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "./api";
import { createTrpc, viaTrpc } from "./trpc";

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

  it("fails as the REST client does, so being offline and a refusal read the same (viaTrpc)", async () => {
    const register = (fetch: typeof globalThis.fetch) =>
      viaTrpc(createTrpc({ server: "https://tuti.example.com", token: "token-1" }, () => {}, fetch).devices.register.mutate({ project: "acme", deviceId: "d", token: "t", platform: "ios" })).catch((error: unknown) => error);
    const offline = await register(async () => {
      throw new TypeError("Network request failed");
    });
    const portal = await register(async () => new Response("<html>Sign in to the Wi-Fi</html>", { status: 200, headers: { "content-type": "text/html" } }));
    const refused = await register(answer(403, { error: { json: { message: "Not yours", code: -32003, data: { code: "FORBIDDEN", httpStatus: 403 } } } }));
    expect([offline, portal, refused].map((error) => error instanceof ApiError && [error.status, error.code])).toEqual([
      [0, "unreachable"],
      [200, "not_tuti"],
      [403, "FORBIDDEN"],
    ]);
  });

  it("reads a date in an answer as its ISO string, as the REST API gave it and the phone keeps it", async () => {
    const at = new Date("2026-11-25T10:00:00.000Z");
    const page = { conversations: [{ number: 7, lastMessageAt: at }], nextCursor: null, total: 1 };
    const trpc = createTrpc({ server: "https://tuti.example.com", token: "token-1" }, () => {}, answer(200, { result: { data: serialize(page) } }));
    const answered = await viaTrpc(trpc.conversations.list.query({ project: "acme", view: "open" }));
    expect(answered).toEqual({ conversations: [{ number: 7, lastMessageAt: "2026-11-25T10:00:00.000Z" }], nextCursor: null, total: 1 });
  });

  it("reads everything else as the web app's client does (superjson): undefined in an array, a Map", async () => {
    const answered = { ids: ["a", undefined, "c"], seen: new Map([["acme", new Date("2026-11-25T10:00:00.000Z")]]), at: new Date("2026-11-25T10:00:00.000Z") };
    const trpc = createTrpc({ server: "https://tuti.example.com", token: "token-1" }, () => {}, answer(200, { result: { data: serialize(answered) } }));
    const read = (await viaTrpc(trpc.account.projects.query({}))) as unknown as { ids: unknown[]; seen: Map<string, Date>; at: string };
    expect(read.ids).toEqual(["a", undefined, "c"]);
    expect(1 in read.ids).toBe(true);
    // A Map is left as superjson gives it (Json<T> says so too); a date outside one is a string.
    expect(read.seen).toBeInstanceOf(Map);
    expect(read.seen.get("acme")).toBeInstanceOf(Date);
    expect(read.at).toBe("2026-11-25T10:00:00.000Z");
  });
});
