// @vitest-environment happy-dom
import { TRPCClientError } from "@trpc/client";
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

/**
 * The widget's Messages calls in the browser (useMessages): a refusal is the server's message, as tRPC sends it to the
 * browser (`data.code`, the operation's own code: init.ts's errorFormatter), and a visitor token that no longer checks out
 * is said to have expired, so the panel forgets it.
 */

const list = vi.fn();
vi.mock("@/components/trpc", () => ({
  useTRPCClient: () => ({ widgetMessages: { list: { query: list } } }),
  widgetCall: () => ({}),
}));

const { useMessages } = await import("./widget-messages-calls");

const roots: Root[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  list.mockReset();
});

/** The calls, as a component gets them. */
async function calls() {
  let got!: ReturnType<typeof useMessages>;
  const Probe = () => ((got = useMessages()), null);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  roots.push(root);
  await act(async () => root.render(h(Probe)));
  return got;
}

/** A refusal as the browser receives it from /api/trpc. */
const refusal = (code: string, message: string) =>
  TRPCClientError.from({ error: { message, code: -32001, data: { code, httpStatus: 401 } } } as never);

test("a visitor token that no longer checks out has expired; the same refusal for the widget's person, or Messages off, hasn't", async () => {
  const { widgetConversations } = await calls();
  list.mockRejectedValue(refusal("unauthorized", "Sign in to message the team"));
  expect(await widgetConversations("acme", { visitor: "old-token" })).toEqual({ error: "Sign in to message the team", expired: true });
  expect(await widgetConversations("acme", { token: "widget-token" })).toEqual({ error: "Sign in to message the team" });
  list.mockRejectedValue(refusal("not_found", "Messages are off for this project"));
  expect(await widgetConversations("acme", { visitor: "old-token" })).toEqual({ error: "Messages are off for this project" });
});

test("no answer at all (offline) is thrown on, not shown as a refusal", async () => {
  const { widgetConversations } = await calls();
  list.mockRejectedValue(new TypeError("Failed to fetch"));
  await expect(widgetConversations("acme", { visitor: "old-token" })).rejects.toThrow("Failed to fetch");
});
