// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const analyse = vi.fn();
const resume = vi.fn();
const client = { codeChanges: { analyse: { mutate: analyse }, resume: { mutate: resume } } };
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
// One router for the page, as Next's: the same object on every render.
const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const toast = { error: vi.fn(), success: vi.fn(), warning: vi.fn() };
vi.mock("sonner", () => ({ toast }));

const { AnalyseCodeChangeButton, ResumeAllButton } = await import("./code-changes");

/** Analyse again (Autopilot's list, a pull request's page) and Home's Resume all: done, the page is read again, its notice and button as they are now. */

const roots: Root[] = [];
beforeEach(() => vi.clearAllMocks());
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  document.body.replaceChildren();
});
const render = async (element: ReturnType<typeof h>) => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  roots.push(root);
  await act(async () => root.render(element));
};
const click = () => act(async () => document.querySelector("button")!.click());

test("Analyse again: analysed, the page is read again; refused, it says why and stays", async () => {
  analyse.mockResolvedValueOnce({ state: "done" });
  await render(h(AnalyseCodeChangeButton, { projectSlug: "acme", codeChangeId: "c1", label: "Analyse again" }));
  await click();
  expect(analyse).toHaveBeenCalledWith({ project: "acme", id: "c1" });
  expect(toast.success).toHaveBeenCalledWith("Analysed");
  expect(router.refresh).toHaveBeenCalledTimes(1);

  analyse.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await click();
  expect(toast.error).toHaveBeenCalledWith("Something went wrong. Try again.");
  expect(router.refresh).toHaveBeenCalledTimes(1);
});

test("still analysing once asked (queued: on Hatchet the job runs later), it says so instead of \"Analysed\"", async () => {
  analyse.mockResolvedValueOnce({ state: "analysing" });
  await render(h(AnalyseCodeChangeButton, { projectSlug: "acme", codeChangeId: "c1", label: "Write it again", queued: "Writing it again… It shows here once it's written." }));
  await click();
  expect(toast.success).toHaveBeenCalledWith("Writing it again… It shows here once it's written.");
});

test("Resume all: resumed, Home is read again; refused, it says why and stays", async () => {
  resume.mockResolvedValueOnce({ failed: 0 });
  await render(h(ResumeAllButton, { projectSlug: "acme" }));
  await click();
  expect(toast.success).toHaveBeenCalledWith("Resumed");
  expect(router.refresh).toHaveBeenCalledTimes(1);

  resume.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await click();
  expect(toast.error).toHaveBeenCalledWith("Something went wrong. Try again.");
  expect(router.refresh).toHaveBeenCalledTimes(1);
});
