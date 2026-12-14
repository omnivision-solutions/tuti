// @vitest-environment happy-dom
import { TRPCClientError } from "@trpc/client";
import { act, createElement as h, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

import { alone, errorMessage, TrpcProvider, useTRPCClient } from "@/components/trpc";
import { PAGE_LANGUAGE_HEADER } from "@/lib/language-addresses";
import { PREVIEW, WIDGET_PANEL } from "@/lib/portal-base";

/** The app's tRPC client says the page's language on a language's address (a save there keeps it as the reader's), and a reader preview. */

const roots: Root[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

/** The headers of the call a portal page at `path` sends (a vote, through the batch link, and as the widget's person). */
async function sentFrom(path: string, widget = false, base = ""): Promise<Headers> {
  window.history.replaceState(null, "", path);
  const fetch = vi.fn(async () => Response.json(widget ? { result: { data: { json: {} } } } : [{ result: { data: { json: {} } } }]));
  vi.stubGlobal("fetch", fetch);
  const Vote = () => {
    const client = useTRPCClient();
    useEffect(() => {
      void client.votes.set.mutate({ project: "acme", number: 1, voted: true }, widget ? { context: { authorization: "Widget a-token" } } : undefined);
    }, [client]);
    return null;
  };
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  roots.push(root);
  await act(async () => root.render(h(TrpcProvider, { base, children: h(Vote) })));
  await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
  const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  return new Headers(init.headers);
}

test("a call from a language's address says its language; from the default address, or the app's, none", async () => {
  expect((await sentFrom("/de/feedback/ideas/dark-mode-1")).get(PAGE_LANGUAGE_HEADER)).toBe("de");
  expect((await sentFrom("/pt-br")).get(PAGE_LANGUAGE_HEADER)).toBe("pt-BR");
  expect((await sentFrom("/feedback/ideas/dark-mode-1")).has(PAGE_LANGUAGE_HEADER)).toBe(false);
  expect((await sentFrom("/app/acme/feedback")).has(PAGE_LANGUAGE_HEADER)).toBe(false);
  // A portal under a path of the team's site: the language after its path.
  expect((await sentFrom("/portal/de/roadmap", false, "/portal")).get(PAGE_LANGUAGE_HEADER)).toBe("de");
});

test("the widget's person's call (its own Authorization, sent on its own) says the page's language too", async () => {
  const headers = await sentFrom("/de/widget", true);
  expect([headers.get(PAGE_LANGUAGE_HEADER), headers.get("authorization")]).toEqual(["de", "Widget a-token"]);
});

test("a call from a page previewed as a reader (?preview=signed-out) says so; from any other page, nothing", async () => {
  expect((await sentFrom("/help/billing?preview=signed-out")).get(PREVIEW.header)).toBe(PREVIEW.value);
  expect((await sentFrom("/de/help?preview=signed-out")).get(PREVIEW.header)).toBe(PREVIEW.value);
  expect((await sentFrom("/help/billing")).has(PREVIEW.header)).toBe(false);
  expect((await sentFrom("/help/billing?preview=other")).has(PREVIEW.header)).toBe(false);
});

test("a call from the widget's panel says so (never the reader cookie's guest), in a language too; from any other page, nothing", async () => {
  expect((await sentFrom("/widget")).get(WIDGET_PANEL.header)).toBe(WIDGET_PANEL.value);
  expect((await sentFrom("/de/widget?tab=feedback")).get(WIDGET_PANEL.header)).toBe(WIDGET_PANEL.value);
  expect((await sentFrom("/portal/widget", false, "/portal")).get(WIDGET_PANEL.header)).toBe(WIDGET_PANEL.value);
  expect((await sentFrom("/feedback/ideas")).has(WIDGET_PANEL.header)).toBe(false);
  expect((await sentFrom("/help/widget")).has(WIDGET_PANEL.header)).toBe(false);
});

test("a call sent `alone` (the widget's sign-in) goes in a request of its own, never batched with another made in the same tick", async () => {
  window.history.replaceState(null, "", "/widget");
  const urls: URL[] = [];
  const fetch = vi.fn(async (input: string | URL) => {
    const url = new URL(String(input), window.location.origin);
    urls.push(url);
    const answer = { result: { data: { json: {} } } };
    return Response.json(url.searchParams.has("batch") ? url.pathname.split(",").map(() => answer) : answer);
  });
  vi.stubGlobal("fetch", fetch);
  const Panel = () => {
    const client = useTRPCClient();
    useEffect(() => {
      // Its ideas read, and the page's person signed in, as the panel opens.
      void client.widgetIdeas.list.query({ project: "acme" }).catch(() => {});
      void client.widgetSession.signIn.mutate({ token: "a-token" }, alone).catch(() => {});
    }, [client]);
    return null;
  };
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  roots.push(root);
  await act(async () => root.render(h(TrpcProvider, { children: h(Panel) })));
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  const signIn = urls.find((url) => url.pathname.includes("widgetSession.signIn"))!;
  expect([signIn.pathname, signIn.searchParams.has("batch")]).toEqual(["/api/trpc/widgetSession.signIn", false]);
  expect(urls.map((url) => url.pathname)).toContain("/api/trpc/widgetIdeas.list");
});

test("a refused input's message is its first issue's words, not the issues as JSON; an operation's own stays as it is", () => {
  const refused = (message: string) => TRPCClientError.from({ error: { message, code: -32600, data: { code: "BAD_REQUEST", httpStatus: 400 } } });
  const issues = JSON.stringify([{ origin: "string", code: "invalid_format", format: "email", path: ["address"], message: "Invalid email address" }]);
  expect(errorMessage(refused(issues))).toBe("Invalid email address");
  expect(errorMessage(refused("This address isn't on a verified domain"))).toBe("This address isn't on a verified domain");
  expect(errorMessage(new Error("offline"))).toBe("Something went wrong. Try again.");
});
