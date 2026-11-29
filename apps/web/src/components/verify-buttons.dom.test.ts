// @vitest-environment happy-dom
import { TRPCClientError } from "@trpc/client";
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const verify = vi.fn();
const verifyAll = vi.fn();
const client = { articles: { verify: { mutate: verify }, verifyAll: { mutate: verifyAll } }, verify: { resume: { mutate: vi.fn() } } };
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
// One router for the page, as Next's: the same object on every render.
const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const toast = { error: vi.fn(), success: vi.fn() };
vi.mock("sonner", () => ({ toast }));

const { VerifyButton } = await import("./verify-button");
const { VerifyAll } = await import("./verify-all");

/** Verify and Verify all's Start: a refusal says why; an unexpected failure (a 500) or a call that never got there says the button's own words. */

/** A failure as the router answers it: its message, with its status. */
const answered = (message: string, httpStatus: number) =>
  new TRPCClientError(message, { result: { error: { message, code: -32600, data: { code: httpStatus === 500 ? "INTERNAL_SERVER_ERROR" : "refused", httpStatus } } } });
const failures = [
  { name: "a refusal (409) says why", error: answered("Connect a GitHub repository first.", 409), says: "Connect a GitHub repository first." },
  { name: "an operation's own 503 says why", error: answered("AI isn't set up on this server", 503), says: "AI isn't set up on this server" },
  { name: "an unexpected failure (500) says the button's words", error: answered("Something went wrong", 500), says: null },
  { name: "a dropped call says the button's words", error: new TypeError("Failed to fetch"), says: null },
];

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
const click = (name: string) =>
  act(async () => [...document.querySelectorAll("button")].find((button) => button.textContent?.includes(name))!.click());

test.each(failures)("Verify: $name", async ({ error, says }) => {
  verify.mockRejectedValueOnce(error);
  await render(h(VerifyButton, { projectSlug: "acme", slug: "billing" }));
  await click("Verify");
  expect(verify).toHaveBeenCalledWith({ project: "acme", slug: "billing" });
  expect(toast.error).toHaveBeenCalledWith(says ?? "Couldn't verify it");
});

test.each(failures)("Verify all's Start: $name", async ({ error, says }) => {
  verifyAll.mockRejectedValueOnce(error);
  await render(h(VerifyAll, { projectSlug: "acme", estimate: { articles: 2, credits: null }, latest: null, unavailable: null }));
  await click("Start verifying");
  await click("Verify 2 articles");
  expect(verifyAll).toHaveBeenCalledWith({ project: "acme" });
  expect(toast.error).toHaveBeenCalledWith(says ?? "Couldn't start Verify all");
});
