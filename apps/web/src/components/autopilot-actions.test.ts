import { TRPCClientError } from "@trpc/client";
import { beforeEach, expect, test, vi } from "vitest";

const applyMany = vi.fn();
const undo = vi.fn();
const client = { codeChangeActions: { applyMany: { mutate: applyMany }, undo: { mutate: undo } } };
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));

// Called outside React, as a plain function: its one hook (the client) is mocked.
const { useAutopilotActions: autopilotActions } = await import("./autopilot-actions");

/** Autopilot's actions as the review pages and Home take them: what happened, or `error` saying why not. */

const actions = autopilotActions("acme");
const answered = (message: string, httpStatus: number) =>
  new TRPCClientError(message, { result: { error: { message, code: -32600, data: { code: httpStatus === 500 ? "INTERNAL_SERVER_ERROR" : "changed", httpStatus } } } });

beforeEach(() => vi.clearAllMocks());

test("Approve: one that didn't go says why (someone else decided it, or it's not found); one that went says nothing", async () => {
  applyMany.mockResolvedValueOnce({ results: [{ id: "a1", status: "failed", code: "conflict", message: "Someone already applied or dismissed this" }] });
  expect(await actions.approve({ id: "a1", comment: "", revision: "v1" })).toEqual({ error: "Someone already applied or dismissed this" });
  expect(applyMany).toHaveBeenCalledWith({ project: "acme", actions: [{ id: "a1", comment: "", revision: "v1" }] });
  applyMany.mockResolvedValueOnce({ results: [{ id: "a1", status: "applied" }] });
  expect(await actions.approve({ id: "a1" })).toEqual({});
});

test("a refusal says why; an unexpected failure (500) or a call that never got there says something went wrong", async () => {
  undo.mockRejectedValueOnce(answered("There's no record of what it changed", 409));
  expect(await actions.undo("a1")).toEqual({ error: "There's no record of what it changed" });
  undo.mockRejectedValueOnce(answered("Something went wrong", 500));
  expect(await actions.undo("a1")).toEqual({ error: "Something went wrong. Try again." });
  undo.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  expect(await actions.undo("a1")).toEqual({ error: "Something went wrong. Try again." });
});
