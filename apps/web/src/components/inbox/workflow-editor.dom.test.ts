// @vitest-environment happy-dom
import { act, createElement as h, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

import type { WorkflowCondition } from "@/lib/workflows";

const update = vi.fn<(input: Record<string, unknown>) => Promise<object>>(async () => ({}));
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("@/components/trpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/trpc")>()),
  useTRPCClient: () => ({ workflows: { update: { mutate: update }, create: { mutate: update } } }),
}));

const { WorkflowEditor } = await import("./workflow-editor");
const { usePreviewPage } = await import("../customize-shell");

afterEach(() => {
  document.body.replaceChildren();
  update.mockClear();
});

function Pane({ children }: { children: ReactNode }) {
  const { provider } = usePreviewPage("Workflow");
  return provider(children);
}

async function editor(conditions: WorkflowCondition[], groups: Record<string, string>) {
  const box = document.createElement("div");
  document.body.append(box);
  const workflow = { name: "Trial first", trigger: "conversation_started" as const, conditions, actions: ["mark_priority" as const], reply: "", enabled: true };
  await act(async () => createRoot(box).render(h(Pane, null, h(WorkflowEditor, { projectSlug: "acme", id: "w1", workflow, groups }))));
  return box;
}

const submit = (box: HTMLElement) => act(async () => box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
const click = (element: Element) => act(async () => (element as HTMLElement).click());
const radio = (box: HTMLElement, value: string) => box.querySelector<HTMLInputElement>(`input[name="workflow-who"][value="${value}"]`)!;

test("with no groups, Conditions starts on the subject, and a group condition says to add a group; with groups, to pick one", async () => {
  let box = await editor([], {});
  await click(radio(box, "conditions"));
  expect(box.querySelector('[aria-label="Conditions"]')!.textContent).toContain("Subject");
  expect(box.querySelector('[aria-label="Condition 1 value"]')).not.toBeNull();
  document.body.replaceChildren();

  box = await editor([{ kind: "in_group", group: "" }], {});
  await submit(box);
  expect(box.textContent).toContain("Add a group in Settings → User data first");
  expect(update).not.toHaveBeenCalled();
  document.body.replaceChildren();

  box = await editor([{ kind: "in_group", group: "" }], { trial: "Trial" });
  await submit(box);
  expect(box.textContent).toContain("Pick a group");
  expect(update).not.toHaveBeenCalled();
});

test("Add condition with ten says why it adds none", async () => {
  const ten = Array.from({ length: 10 }, (_, i) => ({ kind: "match" as const, field: "subject" as const, matcher: "contains" as const, value: `word${i}` }));
  const box = await editor(ten, {});
  await click(box.querySelector("#workflow-add-condition")!);
  expect(box.querySelectorAll('[aria-label="Conditions"] > li')).toHaveLength(10);
  expect(box.querySelector("#workflow-conditions-limit")!.textContent).toBe("Up to 10 conditions");
  // A row gone, it's gone too, and doesn't come back on its own once the list is full again.
  await click(box.querySelector("#workflow-remove-condition-9")!);
  expect(box.querySelector("#workflow-conditions-limit")).toBeNull();
  await click(box.querySelector("#workflow-add-condition")!);
  expect(box.querySelectorAll('[aria-label="Conditions"] > li')).toHaveLength(10);
  expect(box.querySelector("#workflow-conditions-limit")).toBeNull();
});

test("Enter in a condition's value saves, as in the name", async () => {
  const box = await editor([{ kind: "match", field: "subject", matcher: "contains", value: "refund" }], {});
  const value = box.querySelector<HTMLInputElement>('[aria-label="Condition 1 value"]')!;
  // Typed, as React reads it.
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(value, "refunds");
    value.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => value.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ conditions: [{ kind: "match", field: "subject", matcher: "contains", value: "refunds" }] }));
});
