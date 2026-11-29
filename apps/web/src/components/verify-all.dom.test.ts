// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const resume = vi.fn();
const client = { verify: { resume: { mutate: resume } } };
const refresh = vi.fn();
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
// Its Start (articles.verifyAll, still a server action).
vi.mock("@/server/code-changes", () => ({ verifyAll: vi.fn() }));

const { VerifyAll } = await import("./verify-all");

beforeEach(() => vi.clearAllMocks());
afterEach(() => document.body.replaceChildren());

const open = async (stuck: boolean) => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(h(VerifyAll, { projectSlug: "acme", estimate: { articles: 2, credits: null }, latest: null, stuck, unavailable: null })));
  await act(async () => {});
  return root;
};

test("Docs' home's read says the Verify all is stuck: it's asked to go on once (verify.resume), and the page read again when it did", async () => {
  resume.mockResolvedValueOnce({ resumed: true });
  const root = await open(true);
  expect(resume).toHaveBeenCalledWith({ project: "acme" });
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test("not stuck, nothing's asked; asked but nothing moved (it went on meanwhile), the page isn't read again", async () => {
  const quiet = await open(false);
  expect(resume).not.toHaveBeenCalled();
  await act(async () => quiet.unmount());
  resume.mockResolvedValueOnce({ resumed: false });
  const root = await open(true);
  expect(refresh).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
