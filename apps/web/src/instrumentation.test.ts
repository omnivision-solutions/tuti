import { afterEach, expect, test, vi } from "vitest";

/** With jobs inline (no Hatchet, nothing on a schedule), the server runs the scheduled jobs on its own timers. */

const { handlers } = vi.hoisted(() => ({ handlers: new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, { get: (all, key: string) => (all[key] ??= vi.fn(async () => ({}))) }) }));
const failLostExports = vi.hoisted(() => vi.fn(async () => 0));
const fillSearchWords = vi.hoisted(() => vi.fn(async () => 0));
const logOldFormProjects = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@tuti/jobs", () => ({ handlers, failLostExports, logOldFormProjects, fillChangelogSlugs: vi.fn(async () => 0), fillSearchWords, fillSourceHashes: vi.fn(async () => 0), sendAutopilotDigests: vi.fn(), sendAutopilotEmails: vi.fn() }));
vi.mock("@/server/operations/code-changes", () => ({ runDueAutopilot: vi.fn(async () => {}) }));
vi.mock("@/server/spam-models", () => ({ runDueInbox: vi.fn(async () => {}) }));
vi.mock("@tuti/shared", async (original) => ({ ...(await original<object>()), assertEnv: vi.fn(), checkConfig: vi.fn(), billingConfig: vi.fn(), checkAiProvider: vi.fn(async () => {}) }));
vi.mock("@tuti/shared/ses", () => ({ assertSesSettings: vi.fn() }));

import { register } from "./instrumentation";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

test("websites the AI answers from are read again weekly, and exports' files expire, with jobs inline: the hourly jobs run on the server's timer", async () => {
  vi.useFakeTimers();
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("JOBS_DRIVER", "inline");
  vi.stubEnv("AUTOPILOT_TIMER", "");
  await register();

  expect(handlers.knowledgeReadsDue).not.toHaveBeenCalled();
  expect(handlers.expireExports).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(handlers.knowledgeReadsDue).toHaveBeenCalledTimes(1);
  expect(handlers.expireExports).toHaveBeenCalledTimes(1);
});

test("articles' search words still missing are stored as the server starts, without holding it up, and hourly with jobs inline", async () => {
  vi.useFakeTimers();
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("JOBS_DRIVER", "inline");
  vi.stubEnv("AUTOPILOT_TIMER", "");
  fillSearchWords.mockClear();
  fillSearchWords.mockRejectedValueOnce(new Error("the database went away"));
  await register();
  expect(fillSearchWords).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(fillSearchWords).toHaveBeenCalledTimes(2);
});

test("with jobs inline, the steps giving teams' email domains a key are worked each minute on the server's timer", async () => {
  vi.useFakeTimers();
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("JOBS_DRIVER", "inline");
  vi.stubEnv("AUTOPILOT_TIMER", "");
  handlers.workEmailKeySteps!.mockClear();
  await register();

  expect(handlers.workEmailKeySteps).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2 * 60_000);
  expect(handlers.workEmailKeySteps).toHaveBeenCalledTimes(2);
});

test("with jobs inline, the exports the server was building when it stopped are failed as it starts", async () => {
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("JOBS_DRIVER", "inline");
  vi.stubEnv("AUTOPILOT_TIMER", "");
  failLostExports.mockClear();
  await register();
  expect(failLostExports).toHaveBeenCalledTimes(1);
});

test("each start names in the log the projects whose mail names keep the old address (Email providers, EP7), and still starts", async () => {
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("JOBS_DRIVER", "inline");
  vi.stubEnv("AUTOPILOT_TIMER", "");
  logOldFormProjects.mockClear();
  logOldFormProjects.mockRejectedValueOnce(new Error("database down"));
  await expect(register()).resolves.toBeUndefined();
  expect(logOldFormProjects).toHaveBeenCalledTimes(1);
});
