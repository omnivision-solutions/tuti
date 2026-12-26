// @vitest-environment happy-dom
import { TRPCClientError } from "@trpc/client";
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";

/**
 * The widget's Messages calls in the browser (useMessages): a refusal is the server's message, as tRPC sends it to the
 * browser (`data.code`, the operation's own code: init.ts's errorFormatter), and a visitor token that no longer checks out
 * is said to have expired, so the panel forgets it. And the mark as seen: beside a conversation's read, before the list's.
 */

const list = vi.fn();
const get = vi.fn();
const seen = vi.fn();
vi.mock("@/components/trpc", () => ({
  useTRPCClient: () => ({ widgetMessages: { list: { query: list }, get: { query: get }, seen: { mutate: seen } } }),
  widgetCall: () => ({}),
}));

const { useMessages } = await import("./widget-messages-calls");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

test("a conversation opens without waiting for its replies to be marked seen; the list read next waits for every mark on its way, so it never has a count from before", async () => {
  const { widgetConversation } = await calls();
  // The list, back from the conversations: another component, with its own calls.
  const { widgetConversations } = await calls();
  const unseen = new Set([1, 2]);
  const marked: (() => void)[] = [];
  seen.mockImplementation(({ number }: { number: number }) => new Promise<void>((resolve) => void marked.push(resolve)).then(() => void unseen.delete(number)));
  get.mockResolvedValue({ messages: [] });
  list.mockImplementation(async () => ({ conversations: [], unseen: unseen.size }));
  expect(await widgetConversation("acme", {}, 1)).toEqual({ messages: [] });
  expect(await widgetConversation("acme", {}, 2)).toEqual({ messages: [] });
  const listed = widgetConversations("acme", {});
  // The second's first, the first's a while after.
  marked[1]!();
  await new Promise((resolve) => setImmediate(resolve));
  marked[0]!();
  expect(await listed).toEqual({ conversations: [], unseen: 0 });
});

test("a mark as seen that never answers doesn't keep the list from loading", async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const { widgetConversation, widgetConversations } = await calls();
  seen.mockImplementation(() => new Promise(() => {}));
  get.mockResolvedValue({ messages: [] });
  list.mockResolvedValue({ conversations: [], unseen: 1 });
  await widgetConversation("acme", {}, 1);
  const listed = vi.fn();
  void widgetConversations("acme", {}).then(listed);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(listed).toHaveBeenCalledWith({ conversations: [], unseen: 1 });
});
