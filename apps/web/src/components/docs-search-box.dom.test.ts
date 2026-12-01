// @vitest-environment happy-dom
import { MESSAGES } from "@tuti/shared/messages";
import { NextIntlClientProvider } from "next-intl";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("@/components/trpc", () => ({ useTRPCClient: () => ({}) }));

const { DocsSearchBox } = await import("./docs-search-box");

test("⌘K's listener lets a keydown with no key through (a browser's autofill sends one)", async () => {
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  await act(async () => root.render(h(NextIntlClientProvider, { locale: "en", messages: MESSAGES.en, timeZone: "UTC" } as never, h(DocsSearchBox, { askAI: false, shortcut: true }))));
  const errors: unknown[] = [];
  const onError = (event: ErrorEvent) => errors.push(event.error);
  window.addEventListener("error", onError);
  // Taken down even if the keydown throws, so no listener outlives the test (into another file's, in this worker).
  try {
    document.body.dispatchEvent(new Event("keydown", { bubbles: true }));
  } finally {
    window.removeEventListener("error", onError);
    act(() => root.unmount());
    box.remove();
  }
  expect(errors).toEqual([]);
});
