// @vitest-environment happy-dom
import { TRPCClientError } from "@trpc/client";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const dismiss = vi.fn();
// One client for the page, as the provider's.
const client = { docs: { dismissGap: { mutate: dismiss } } };
const refresh = vi.fn();
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useRouter: () => ({ refresh }) }));
vi.mock("sonner", () => ({ toast }));
// The rest of the docs' components (not rendered here).
vi.mock("@/server/docs", () => ({}));
vi.mock("@/server/images", () => ({}));
vi.mock("@/server/rewrite", () => ({}));

const { DismissGapButton } = await import("./docs");

beforeEach(() => vi.clearAllMocks());
afterEach(() => document.body.replaceChildren());

async function click() {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(h(DismissGapButton, { projectSlug: "acme", question: "Can I pay with crypto?" })));
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Dismiss “Can I pay with crypto?”"]')!.click());
}

test("Dismiss on a question sends it to docs.dismissGap; saved, the page is refreshed (Reporting's list without it)", async () => {
  dismiss.mockResolvedValueOnce({ dismissed: "Can I pay with crypto?" });
  await click();
  expect(dismiss).toHaveBeenCalledWith({ project: "acme", question: "Can I pay with crypto?" });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(toast.success).toHaveBeenCalledWith("Dismissed");
});

test("a refused Dismiss says why, and leaves the page as it is", async () => {
  const message = "No such project, or it isn't yours";
  dismiss.mockRejectedValueOnce(new TRPCClientError(message, { result: { error: { message, code: -32600, data: { code: "NOT_FOUND", httpStatus: 404 } } } }));
  await click();
  expect(toast.error).toHaveBeenCalledWith(message);
  expect(refresh).not.toHaveBeenCalled();
});
