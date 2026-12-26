import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { enqueueAll, handlers } from "./index";

/** Hatchet's side: what it took, in order, and which of its requests it refuses. */
let taken: { workflowName: string; input: unknown }[] = [];
let requests = 0;
let refuses: (request: number) => boolean = () => false;
function take(jobs: typeof taken) {
  requests++;
  if (refuses(requests)) {
    throw new Error("Hatchet isn't answering");
  }
  taken.push(...jobs);
}
vi.mock("@tuti/shared/hatchet", () => ({
  getHatchet: () => ({
    runNoWait: async (workflowName: string, input: unknown) => take([{ workflowName, input }]),
    admin: { runWorkflows: async (jobs: typeof taken) => take(jobs) },
  }),
}));

beforeEach(() => {
  [taken, requests, refuses] = [[], 0, () => false];
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const posts = (count: number) => Array.from({ length: count }, (_, i) => ({ postId: `p${i}` }));

test("on Hatchet, a request that fails leaves its own jobs to the caller, each named, and the rest are still queued, in order", async () => {
  vi.stubEnv("JOBS_DRIVER", "hatchet");
  refuses = (request) => request === 2;
  const queued: number[] = [];
  const failed: number[] = [];
  await enqueueAll("postShipped", posts(1_200), (at, error) => (error ? failed : queued).push(at));

  // Every job is told of once: queued, or failed.
  expect([...queued, ...failed].sort((a, b) => a - b)).toEqual(posts(1_200).map((_, i) => i));
  expect(failed.length).toBeGreaterThan(0);
  expect(queued.length).toBeGreaterThan(0);
  expect(taken).toEqual(queued.map((at) => ({ workflowName: "post-shipped", input: { postId: `p${at}` } })));
  expect(requests).toBeLessThan(10);
});

test("inline, jobs run one after another, each told of as it ends, and one that fails stops none of the others", async () => {
  vi.stubEnv("JOBS_DRIVER", "inline");
  const events: string[] = [];
  vi.spyOn(handlers, "postShipped").mockImplementation(async ({ postId }) => {
    events.push(`${postId} starts`);
    await new Promise((resolve) => setImmediate(resolve));
    if (postId === "p1") {
      throw new Error("failed");
    }
    return {};
  });
  await enqueueAll("postShipped", posts(3), (at, error) => events.push(`p${at} ${error ? "failed" : "done"}`));
  expect(events).toEqual(["p0 starts", "p0 done", "p1 starts", "p1 failed", "p2 starts", "p2 done"]);
});
