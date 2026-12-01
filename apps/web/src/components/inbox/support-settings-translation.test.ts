// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import { afterEach, expect, test, vi } from "vitest";

// support.update as the page calls it: resolves, or rejects with the refusal.
const update = vi.hoisted(() => vi.fn(async (_input: Record<string, unknown>): Promise<unknown> => ({})));
vi.mock("@/components/trpc", () => ({ useTRPCClient: () => ({ support: { update: { mutate: update } } }), errorMessage: (error: Error) => error.message }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

const { TranslationSettings } = await import("./support-settings");

async function render(props: { translate?: boolean; teamLanguage?: string; ai?: boolean; credits?: boolean } = {}) {
  const root = document.createElement("div");
  document.body.append(root);
  await act(async () => createRoot(root).render(h(TranslationSettings, { projectSlug: "acme", translate: false, teamLanguage: "en", ai: true, credits: false, ...props })));
  return { root, toggle: root.querySelector<HTMLInputElement>("#translate-conversations")! };
}

afterEach(() => {
  vi.restoreAllMocks();
  update.mockReset();
  update.mockImplementation(async () => ({}));
  document.body.replaceChildren();
});

test("without AI on the server, Translate conversations can't be turned on, and says why; on, it can still be turned off", async () => {
  const off = await render({ ai: false });
  expect(off.toggle.disabled).toBe(true);
  expect(off.root.textContent).toContain("Needs AI, which isn't set up on this server.");
  document.body.replaceChildren();
  const on = await render({ translate: true, ai: false });
  expect(on.toggle.disabled).toBe(false);
  expect(on.root.textContent).toContain("Needs AI");
  document.body.replaceChildren();
  // With AI it can be turned on; what it costs, behind the row's ⓘ, only where credits are on.
  const ai = await render();
  expect(ai.toggle.disabled).toBe(false);
  expect(ai.root.querySelector('[aria-label="More about this setting"]')).toBeNull();
  document.body.replaceChildren();
  const paid = await render({ credits: true });
  await act(async () => paid.root.querySelector<HTMLElement>('[aria-label="More about this setting"]')!.click());
  expect(document.body.textContent).toContain("Uses credits.");
  // Closed again: an open popover would keep the next test's focus.
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
});

test("the launch languages are named as the portal names them (Chinese as 简体中文, whatever the browser's Intl says)", async () => {
  const { root } = await render({ teamLanguage: "zh-CN" });
  expect(root.querySelector("#team-language")?.textContent).toContain("简体中文");
});

test("a team language set through the API that isn't offered here is still shown as it is", async () => {
  const { root } = await render({ teamLanguage: "sv" });
  expect(root.querySelector("#team-language")?.textContent).toContain("Svenska");
});

test("while the switch saves it keeps focus and takes no second change; a refused save puts it back and says why", async () => {
  const refused = vi.spyOn(toast, "error");
  let refuse!: (error: Error) => void;
  update.mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
  const { toggle } = await render();
  toggle.focus();
  await act(async () => toggle.click());
  expect(update).toHaveBeenCalledWith({ project: "acme", translate: true });
  expect([toggle.checked, toggle.disabled, toggle.getAttribute("aria-disabled"), document.activeElement === toggle]).toEqual([true, false, "true", true]);
  await act(async () => toggle.click());
  expect(update).toHaveBeenCalledTimes(1);
  await act(async () => refuse(new Error("AI isn't set up on this server")));
  expect(toggle.checked).toBe(false);
  expect(refused.mock.calls).toEqual([["AI isn't set up on this server"]]);
});

test("while a change saves, the team language stays focusable but read-only", async () => {
  let answer!: (result: unknown) => void;
  update.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  const { root, toggle } = await render();
  const trigger = root.querySelector<HTMLElement>("#team-language")!;
  expect(trigger.hasAttribute("data-readonly")).toBe(false);
  await act(async () => toggle.click());
  expect([trigger.hasAttribute("data-readonly"), trigger.hasAttribute("disabled"), trigger.hasAttribute("data-disabled")]).toEqual([true, false, false]);
  await act(async () => answer({}));
  expect(trigger.hasAttribute("data-readonly")).toBe(false);
});
