// @vitest-environment happy-dom
import { MESSAGES } from "@tuti/shared/messages";
import { NextIntlClientProvider } from "next-intl";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";

import { type DocsAssistant, DocsAssistantContext } from "@/components/docs-assistant-context";

const { AskQuestionBar } = await import("./docs-assistant");

afterEach(() => document.body.replaceChildren());

test("asked with Send, the assistant opens from the field: what it gives focus back to, not Send, which goes disabled as the bar empties", async () => {
  // The assistant notes what has focus as it's asked: where it gives focus back on closing (PortalAssistant's open).
  const openedFrom: (Element | null)[] = [];
  const assistant = { ask: () => openedFrom.push(document.activeElement), open: () => {} } as unknown as DocsAssistant;
  const box = document.body.appendChild(document.createElement("div"));
  await act(async () =>
    createRoot(box).render(
      h(NextIntlClientProvider, { locale: "en", messages: MESSAGES.en, timeZone: "UTC" } as never, h(DocsAssistantContext.Provider, { value: assistant }, h(AskQuestionBar))),
    ),
  );
  const field = box.querySelector<HTMLInputElement>('input[aria-label="Ask a question"]')!;
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setValue.call(field, "Is there an API?");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const send = box.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(send.disabled).toBe(false);
  send.focus();
  await act(async () => send.click());
  expect(openedFrom).toEqual([field]);
  expect(field.value).toBe("");
});

test("⌘I or Ctrl+I focuses the bar, but not while the reader is typing in another field", async () => {
  const assistant = { ask: () => {}, open: () => {} } as unknown as DocsAssistant;
  const other = document.body.appendChild(document.createElement("input"));
  const box = document.body.appendChild(document.createElement("div"));
  await act(async () =>
    createRoot(box).render(
      h(NextIntlClientProvider, { locale: "en", messages: MESSAGES.en, timeZone: "UTC" } as never, h(DocsAssistantContext.Provider, { value: assistant }, h(AskQuestionBar))),
    ),
  );
  const field = box.querySelector<HTMLInputElement>('input[aria-label="Ask a question"]')!;
  const press = (target: Element) => target.dispatchEvent(new KeyboardEvent("keydown", { key: "i", ctrlKey: true, bubbles: true }));
  other.focus();
  press(other);
  expect(document.activeElement).toBe(other);
  other.blur();
  press(document.body);
  expect(document.activeElement).toBe(field);
});
