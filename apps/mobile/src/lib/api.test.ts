import { describe, expect, it, vi } from "vitest";

import { authRequest } from "./api";

const answer = (status: number, body: unknown) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));

describe("signing in and out (/api/auth)", () => {
  it("says when the server can't be reached or doesn't answer in JSON", async () => {
    const down = vi.fn<typeof fetch>(async () => {
      throw new TypeError("Network request failed");
    });
    await expect(authRequest("https://tuti.example.com", "/get-session", {}, down)).rejects.toMatchObject({
      status: 0,
      message: "Couldn't reach tuti.example.com. Check the address and your connection.",
    });
    const html = vi.fn<typeof fetch>(async () => new Response("<html>Bad gateway</html>", { status: 502 }));
    await expect(authRequest("https://tuti.example.com", "/get-session", {}, html)).rejects.toMatchObject({
      status: 502,
      message: "tuti.example.com didn't answer like a Tuti server (502). Check the address and your connection.",
    });
    // A Wi-Fi login page answers 200: that's no answer either (a session check's `null` would sign out).
    const portal = vi.fn<typeof fetch>(async () => new Response("<html>Accept the terms</html>", { status: 200 }));
    await expect(authRequest("https://tuti.example.com", "/get-session", { cookie: "c" }, portal)).rejects.toMatchObject({ code: "not_tuti" });
    expect(await authRequest("https://tuti.example.com", "/get-session", { cookie: "c" }, answer(200, null))).toBeNull();
    const empty = vi.fn<typeof fetch>(async () => new Response("", { status: 500 }));
    await expect(authRequest("https://tuti.example.com", "/get-session", {}, empty)).rejects.toMatchObject({ status: 500, code: "not_tuti" });
  });
});
