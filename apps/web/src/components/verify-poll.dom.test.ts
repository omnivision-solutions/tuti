// @vitest-environment happy-dom
import { TRPCClientError } from "@trpc/client";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const settle = vi.fn();
const client = { articles: { settleVerifications: { mutate: settle } } };
const refresh = vi.fn();
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const { VERIFY_POLL_MS, VerifyPoll } = await import("./verify-poll");

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const open = async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(h(VerifyPoll, { projectSlug: "acme", slug: "billing" })));
  return root;
};
const tick = () => act(async () => vi.advanceTimersByTimeAsync(VERIFY_POLL_MS));

test("while the run goes it asks every few seconds, settling a stopped one; once it's over, the panel is read again, and again until the page shows it over", async () => {
  settle.mockResolvedValueOnce({ running: true }).mockResolvedValue({ running: false });
  const root = await open();
  await tick();
  expect(settle).toHaveBeenCalledWith({ project: "acme", slug: "billing" });
  expect(refresh).not.toHaveBeenCalled();
  await tick();
  expect(refresh).toHaveBeenCalledTimes(1);
  // The refresh didn't arrive (still here): asked, and read again.
  await tick();
  expect(refresh).toHaveBeenCalledTimes(2);
  // Shown over: the panel takes it away, and nothing more is asked.
  await act(async () => root.unmount());
  await tick();
  expect(settle).toHaveBeenCalledTimes(3);
});

test.each([401, 403])("refused with %i (signed out, off the team now): it stops asking, without reading the page again", async (httpStatus) => {
  settle.mockRejectedValueOnce(new TRPCClientError("Refused", { result: { error: { message: "Refused", code: -32600, data: { code: "forbidden", httpStatus } } } }));
  const root = await open();
  await tick();
  await tick();
  expect(settle).toHaveBeenCalledTimes(1);
  expect(refresh).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

test("the article gone (404): it stops asking without reading the page again; left before an answer, it isn't acted on", async () => {
  settle.mockRejectedValueOnce(new TRPCClientError("There's no article", { result: { error: { message: "There's no article", code: -32600, data: { code: "not_found", httpStatus: 404 } } } }));
  const gone = await open();
  await tick();
  await tick();
  expect(settle).toHaveBeenCalledTimes(1);
  expect(refresh).not.toHaveBeenCalled();
  await act(async () => gone.unmount());
  let answer!: (value: { running: boolean }) => void;
  settle.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  const left = await open();
  await tick();
  await act(async () => left.unmount());
  await act(async () => answer({ running: false }));
  expect(refresh).not.toHaveBeenCalled();
});

test("a slow answer isn't asked over: the next ask comes a while after the answer, one at a time", async () => {
  let answer!: (value: { running: boolean }) => void;
  settle.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve))).mockResolvedValue({ running: true });
  const root = await open();
  await tick();
  // Still on its way, three more intervals pass: no second ask.
  await tick();
  await tick();
  await tick();
  expect(settle).toHaveBeenCalledTimes(1);
  await act(async () => answer({ running: true }));
  await tick();
  expect(settle).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
});
