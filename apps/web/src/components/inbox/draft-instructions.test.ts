// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const saves = vi.hoisted(() => vi.fn());
const refreshes = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: refreshes }) }));
vi.mock("@/components/trpc", () => ({ useTRPCClient: () => ({ support: { update: { mutate: saves } } }), errorMessage: () => "Couldn't save that." }));
vi.mock("@/server/inbox", () => ({}));

const { DraftInstructionsForm } = await import("./support-settings");

beforeEach(() => {
  saves.mockReset();
  refreshes.mockReset();
});
afterEach(() => document.body.replaceChildren());

test("Instructions for drafts as support.update gets them: line breaks as the box shows them; a save refreshes the page, a refused one doesn't", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  await act(async () => createRoot(root).render(h(DraftInstructionsForm, { projectSlug: "acme", instructions: "" })));
  // A form sends a textarea's line breaks as CRLF.
  root.querySelector<HTMLTextAreaElement>('[name="instructions"]')!.value = "Be brief.\r\nEnd with a question.";
  const submit = () => act(async () => void root.querySelector("form")!.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true })));
  saves.mockResolvedValue({});
  await submit();
  expect(saves).toHaveBeenCalledExactlyOnceWith({ project: "acme", draftInstructions: "Be brief.\nEnd with a question." });
  expect(refreshes).toHaveBeenCalledOnce();
  saves.mockClear();
  refreshes.mockClear();
  saves.mockRejectedValue(new Error("refused"));
  await submit();
  expect(saves).toHaveBeenCalledOnce();
  expect(refreshes).not.toHaveBeenCalled();
  expect(root.textContent).toContain("Couldn't save that.");
});
