// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

import type { WorkflowCondition } from "@/lib/workflows";

const update = vi.fn<(input: Record<string, unknown>) => Promise<object>>(async () => ({}));
const remove = vi.fn<(input: Record<string, unknown>) => Promise<object>>(async () => ({}));
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/app/acme/settings/workflows/w1" }));
vi.mock("@/components/trpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/trpc")>()),
  useTRPCClient: () => ({ workflows: { update: { mutate: update }, create: { mutate: update }, delete: { mutate: remove } } }),
}));

const { WorkflowEditor } = await import("./workflow-editor");

afterEach(() => {
  document.body.replaceChildren();
  update.mockClear();
  remove.mockClear();
});

const TRANSLATES = { ai: true, on: true, credits: false };

async function editor(conditions: WorkflowCondition[], groups: Record<string, string>, id: string | null = "w1", translation = TRANSLATES) {
  const box = document.createElement("div");
  document.body.append(box);
  const workflow = { name: "Trial first", trigger: "conversation_started" as const, conditions, actions: ["mark_priority" as const], reply: "", translate: false, enabled: true, signedOut: false };
  await act(async () => createRoot(box).render(h(WorkflowEditor, { projectSlug: "acme", id, workflow, groups, translation })));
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

test("the name, in the header's title: Escape puts back what's saved, Enter saves", async () => {
  const box = await editor([], {});
  const name = box.querySelector<HTMLInputElement>("header #workflow-name")!;
  const type = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, text);
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const press = (key: string) => act(async () => name.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
  await type("Trial last");
  await press("Escape");
  expect(name.value).toBe("Trial first");
  await type("Trial last");
  await press("Enter");
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ name: "Trial last" }));
});

test("the header's heading is the saved name, or New workflow, not the name's draft", async () => {
  let box = await editor([], {});
  const name = box.querySelector<HTMLInputElement>("header #workflow-name")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Trial last");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(box.querySelector("h1")!.textContent).toBe("Trial first");
  document.body.replaceChildren();
  box = await editor([], {}, null);
  expect(box.querySelector("h1")!.textContent).toBe("New workflow");
});

test("Delete waits for a save still going", async () => {
  let release!: () => void;
  update.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve({}))));
  const box = await editor([], {});
  const name = box.querySelector<HTMLInputElement>("header #workflow-name")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Trial last");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await submit(box);
  expect(update).toHaveBeenCalled();
  await click([...box.querySelectorAll("button")].find((button) => button.textContent === "Delete")!);
  await click([...document.querySelectorAll('[role="alertdialog"] button')].find((button) => button.textContent === "Delete")!);
  expect(remove).not.toHaveBeenCalled();
  await act(async () => release());
  expect(remove).toHaveBeenCalled();
});

test("the set reply's translate switch says when it can't translate, and what it costs", async () => {
  const note = async (translation: typeof TRANSLATES, translate = false) => {
    const box = document.createElement("div");
    document.body.append(box);
    const workflow = { name: "Hold", trigger: "about_to_hand_over" as const, conditions: [], actions: ["reply_text" as const], reply: "Hi", translate, enabled: true, signedOut: false };
    await act(async () => createRoot(box).render(h(WorkflowEditor, { projectSlug: "acme", id: "w1", workflow, groups: {}, translation })));
    const toggle = box.querySelector<HTMLInputElement>("#workflow-reply-translate")!;
    const text = box.querySelector("#workflow-reply-translate-note")?.textContent ?? null;
    document.body.replaceChildren();
    return { text, disabled: toggle.getAttribute("aria-disabled") === "true" };
  };
  // No AI on the server: it can't be turned on, only off.
  expect(await note({ ai: false, on: true, credits: false })).toEqual({ text: "Needs AI, which isn't set up on this server.", disabled: true });
  // Pressing it there changes nothing; one saved on turns off, and stays focusable (aria-disabled, never disabled).
  const box = document.createElement("div");
  document.body.append(box);
  const reply = (translate: boolean) => ({ name: "Hold", trigger: "about_to_hand_over" as const, conditions: [], actions: ["reply_text" as const], reply: "Hi", translate, enabled: true, signedOut: false });
  const root = createRoot(box);
  await act(async () => root.render(h(WorkflowEditor, { projectSlug: "acme", id: "w1", workflow: reply(false), groups: {}, translation: { ai: false, on: true, credits: false } })));
  await click(box.querySelector("#workflow-reply-translate")!);
  expect(box.querySelector<HTMLInputElement>("#workflow-reply-translate")!.checked).toBe(false);
  await act(async () => root.unmount());
  document.body.replaceChildren();
  const saved = document.createElement("div");
  document.body.append(saved);
  await act(async () => createRoot(saved).render(h(WorkflowEditor, { projectSlug: "acme", id: "w1", workflow: reply(true), groups: {}, translation: { ai: false, on: true, credits: false } })));
  const toggle = saved.querySelector<HTMLInputElement>("#workflow-reply-translate")!;
  toggle.focus();
  await click(toggle);
  expect(toggle.checked).toBe(false);
  expect(toggle.disabled).toBe(false);
  expect(document.activeElement).toBe(toggle);
  document.body.replaceChildren();
  expect(await note({ ai: false, on: true, credits: false }, true)).toMatchObject({ disabled: false });
  expect(await note({ ai: true, on: false, credits: true }, true)).toEqual({ text: "Needs Translate conversations, in Settings → Languages.", disabled: false });
  expect(await note({ ai: true, on: true, credits: true }, true)).toEqual({ text: "Uses credits.", disabled: false });
  expect(await note({ ai: true, on: true, credits: true })).toEqual({ text: null, disabled: false });
  expect(await note(TRANSLATES, true)).toEqual({ text: null, disabled: false });
});

test("a set reply added starts translated where the server has AI, and one turned off is saved off", async () => {
  const added = async (translation: typeof TRANSLATES) => {
    const box = document.body.appendChild(document.createElement("div"));
    const workflow = { name: "Hold", trigger: "about_to_hand_over" as const, conditions: [], actions: [], reply: "Hi", translate: false, enabled: true, signedOut: false };
    await act(async () => createRoot(box).render(h(WorkflowEditor, { projectSlug: "acme", id: null, workflow, groups: {}, translation })));
    await click(box.querySelector("#workflow-add-action")!);
    await click([...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent === "Reply with set text")!);
    return box.querySelector<HTMLInputElement>("#workflow-reply-translate")!;
  };
  expect((await added(TRANSLATES)).checked).toBe(true);
  document.body.replaceChildren();
  // Without Translate conversations it's on too: it translates once that's turned on.
  expect((await added({ ai: true, on: false, credits: false })).checked).toBe(true);
  document.body.replaceChildren();
  // Without AI it can't translate: off.
  expect((await added({ ai: false, on: false, credits: false })).checked).toBe(false);
  document.body.replaceChildren();

  // Turned off, it's sent off, as on is sent on: always said, never left out.
  const toggle = await added(TRANSLATES);
  await click(toggle);
  await submit(document.body);
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ actions: [{ kind: "reply_text", text: "Hi", translate: false }] }));
});

test("a set reply added and removed again leaves nothing to save", async () => {
  const box = document.body.appendChild(document.createElement("div"));
  const workflow = { name: "Hold", trigger: "about_to_hand_over" as const, conditions: [], actions: ["dont_hand_over" as const], reply: "", translate: false, enabled: true, signedOut: false };
  await act(async () => createRoot(box).render(h(WorkflowEditor, { projectSlug: "acme", id: "w1", workflow, groups: {}, translation: TRANSLATES })));
  await click(box.querySelector("#workflow-add-action")!);
  await click([...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent === "Reply with set text")!);
  await click(box.querySelector("#workflow-remove-reply_text")!);
  await submit(box);
  expect(update).toHaveBeenCalledWith({ project: "acme", id: "w1" });
});

test("a saved set reply removed and added back is as it was saved: its switch off stays off", async () => {
  const box = document.body.appendChild(document.createElement("div"));
  const workflow = { name: "Hold", trigger: "about_to_hand_over" as const, conditions: [], actions: ["reply_text" as const], reply: "Hi", translate: false, enabled: true, signedOut: false };
  await act(async () => createRoot(box).render(h(WorkflowEditor, { projectSlug: "acme", id: "w1", workflow, groups: {}, translation: TRANSLATES })));
  await click(box.querySelector("#workflow-remove-reply_text")!);
  await click(box.querySelector("#workflow-add-action")!);
  await click([...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent === "Reply with set text")!);
  expect(box.querySelector<HTMLInputElement>("#workflow-reply-translate")!.checked).toBe(false);
});
