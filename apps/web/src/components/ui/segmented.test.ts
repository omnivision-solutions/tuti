// @vitest-environment happy-dom
import { act, createElement as h, useState } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";

vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => {}, push: () => {} }) }));

const { useCustomizeForm, usePreviewPage } = await import("@/components/customize-shell");
const { Segmented } = await import("./segmented");

afterEach(() => document.body.replaceChildren());

const OPTIONS = [
  { value: "chat", label: "Chat" },
  { value: "megaphone", label: "Megaphone" },
] as const;

/**
 * A controlled `Segmented` in a Customize form, as Settings → Widget keeps its icon: React's value in `data-value`, and
 * whether "Save changes" would be enabled in `data-dirty`. `accepts`: false for a choice the page turns down (an
 * upgrade prompt instead).
 */
function Page({ accepts }: { accepts: boolean }) {
  const { provider, dirty } = usePreviewPage("Widget");
  return h("div", { "data-dirty": String(dirty) }, provider(h(IconForm, { accepts })));
}
function IconForm({ accepts }: { accepts: boolean }) {
  const [value, setValue] = useState<string>("chat");
  const { form } = useCustomizeForm({ save: async () => ({}) });
  return h(
    "form",
    { ...form, "data-value": value },
    h(Segmented, { name: "icon", "aria-label": "Icon", options: OPTIONS, value, onValueChange: (next: string) => accepts && setValue(next) }),
  );
}

const radio = (value: string) => document.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;

/** Renders the page as the server sends it, clicks Megaphone before the scripts run, then hydrates. */
async function clickBeforeHydrating(accepts: boolean) {
  const container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderToString(h(Page, { accepts }));
  // Clicked before hydration: only the browser sees it.
  radio("megaphone").closest("label")!.click();
  expect(radio("megaphone").checked).toBe(true);
  // Not a choice the browser put back from before a reload or Back (form restoring is off for these radios).
  expect(radio("megaphone").getAttribute("autocomplete")).toBe("off");
  await act(async () => {
    hydrateRoot(container, h(Page, { accepts }));
  });
  return { dirty: container.firstElementChild!.getAttribute("data-dirty"), value: document.querySelector("form")!.getAttribute("data-value") };
}

test("a controlled choice clicked before the page hydrates counts once it has: it's React's value, and the form has a change to save", async () => {
  expect(await clickBeforeHydrating(true)).toEqual({ dirty: "true", value: "megaphone" });
  expect(radio("megaphone").checked).toBe(true);
  expect(radio("chat").checked).toBe(false);
});

test("a choice clicked before the page hydrates that the page turns down leaves the radios as they were, and nothing to save", async () => {
  expect(await clickBeforeHydrating(false)).toEqual({ dirty: "false", value: "chat" });
  expect(radio("chat").checked).toBe(true);
  expect(radio("megaphone").checked).toBe(false);
});
