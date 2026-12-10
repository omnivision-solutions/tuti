// @vitest-environment happy-dom
import { TRPCClientError } from "@trpc/client";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

// The card's save (aiFirst.update), refused.
const mutate = vi.fn<() => Promise<object>>();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/components/trpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/trpc")>()),
  useTRPCClient: () => ({ aiFirst: { update: { mutate } } }),
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const { AiFirstSettings } = await import("./ai-first-settings");

afterEach(() => document.body.replaceChildren());

// Settings → Tuti AI → Answers saves this card and the others with one "Save changes": the other's "saved" toast mustn't be
// all that's said when this one fails, its card perhaps off the screen.
test("a save that's refused says why in a toast and under the card, and the switch stays as it was turned", async () => {
  const reason = "Keep the name under 50 characters";
  mutate.mockRejectedValue(Object.assign(new TRPCClientError(reason), { shape: { message: reason } }));
  const box = document.body.appendChild(document.createElement("div"));
  await act(async () =>
    createRoot(box).render(h(AiFirstSettings, { projectSlug: "acme", projectName: "Acme", settings: { widget: true, email: false, name: null, closeAfterDays: 3, offFor: [] }, maxName: 50 })),
  );
  const widget = box.querySelector<HTMLInputElement>("#ai-first-widget")!;
  await act(async () => widget.click());
  await act(async () => widget.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith(reason));
  expect(box.querySelector('[data-slot="field-error"]')?.textContent).toBe(reason);
  expect(widget.checked).toBe(false);
  expect(toast.success).not.toHaveBeenCalled();
});
