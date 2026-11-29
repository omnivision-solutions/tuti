// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const status = vi.fn();
const client = { articles: { screenshotsStatus: { mutate: status } } };
const refresh = vi.fn();
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const { LeftoverScreenshots } = await import("./leftover-screenshots");

beforeEach(() => vi.clearAllMocks());
afterEach(() => document.body.replaceChildren());

const open = async (revision: string) => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(h(LeftoverScreenshots, { projectSlug: "acme", slug: "billing", revision })));
  return root;
};

test("a run's leftover screenshots are placed as the editor opens, and the page refreshed only when that saved a new version", async () => {
  status.mockResolvedValueOnce({ running: false, savedAt: "r2" });
  const placed = await open("r1");
  expect(status).toHaveBeenCalledWith({ project: "acme", slug: "billing" });
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => placed.unmount());
  // Nothing placed (the version shown is still the newest): no refresh, so no loop.
  status.mockResolvedValueOnce({ running: false, savedAt: "r1" });
  const unchanged = await open("r1");
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => unchanged.unmount());
});
