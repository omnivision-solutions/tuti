// @vitest-environment happy-dom
import { TRPCClientError } from "@trpc/client";
import { act, createElement as h, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const restore = vi.fn();
const restoreTakesOut = vi.fn();
const publish = vi.fn();
const client = { articles: { restore: { mutate: restore }, restoreTakesOut: { query: restoreTakesOut }, publish: { mutate: publish } } };
const refresh = vi.fn();
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));

const { useArticleSaves } = await import("./article-saves");

let saves!: ReturnType<typeof useArticleSaves>;
function Page() {
  const hooked = useArticleSaves("acme");
  useEffect(() => {
    saves = hooked;
  });
  return null;
}

beforeEach(async () => {
  vi.clearAllMocks();
  await act(async () => createRoot(document.body.appendChild(document.createElement("div"))).render(h(Page)));
});
afterEach(() => document.body.replaceChildren());

/** A refusal as /api/trpc answers it: the operation's code (or the router's, in capitals). */
const refused = (message: string, code: string, httpStatus = 409) => new TRPCClientError(message, { result: { error: { message, code: -32600, data: { code, httpStatus } } } });

test("Restore that takes out Autopilot's waiting edits asks first, naming them; none left by then, it's restored as asked", async () => {
  restore.mockRejectedValueOnce(refused("Restoring this version takes out PR #76's edit", "edits_waiting"));
  restoreTakesOut.mockResolvedValueOnce({ message: "Restoring this version takes out PR #76's edit, which waits", edits: ["edit-76"] });
  expect(await saves.restore("appearance", "r1")).toEqual({ confirm: { message: "Restoring this version takes out PR #76's edit, which waits", edits: ["edit-76"] } });
  expect(restoreTakesOut).toHaveBeenCalledWith({ project: "acme", slug: "appearance", revision: "r1" });
  expect(refresh).not.toHaveBeenCalled();
  // Confirmed: those dismissed.
  restore.mockResolvedValueOnce({ slug: "appearance" });
  expect(await saves.restore("appearance", "r1", ["edit-76"])).toEqual({ slug: "appearance" });
  expect(restore).toHaveBeenLastCalledWith({ project: "acme", slug: "appearance", revision: "r1", dismissEdits: ["edit-76"] });
  expect(refresh).toHaveBeenCalledTimes(1);
  // Decided meanwhile: nothing to name, so restored as asked.
  restore.mockRejectedValueOnce(refused("Restoring this version takes out PR #77's edit", "edits_waiting")).mockResolvedValueOnce({ slug: "appearance" });
  restoreTakesOut.mockResolvedValueOnce({ message: null, edits: [] });
  expect(await saves.restore("appearance", "r1")).toEqual({ slug: "appearance" });
  expect(restore).toHaveBeenCalledTimes(4);
});

test("a refusal keeps its code for the publish queue: the operation's, the router's in lower case, or unreachable", async () => {
  publish.mockRejectedValueOnce(refused("An Autopilot edit needs review first", "edits_required"));
  expect(await saves.publish("billing")).toEqual({ error: "An Autopilot edit needs review first", code: "edits_required" });
  publish.mockRejectedValueOnce(refused("Only the project's team can do this", "FORBIDDEN", 403));
  expect(await saves.publish("billing")).toEqual({ error: "Only the project's team can do this", code: "forbidden" });
  publish.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  expect(await saves.publish("billing")).toEqual({ error: "Couldn't reach the server", code: "unreachable" });
  expect(refresh).not.toHaveBeenCalled();
});
