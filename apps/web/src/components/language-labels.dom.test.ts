// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

const mutate = vi.fn(async () => ({}));
const widgetMutate = vi.fn(async () => ({}));
vi.mock("@/components/refreshing-save", () => ({
  useRefreshingSave: () => ({
    client: { navigation: { updateTranslation: { mutate } }, widget: { updateTranslation: { mutate: widgetMutate } } },
    save: async (call: () => Promise<unknown>) => (await call(), {}),
  }),
}));
vi.mock("@/components/docs-saves", () => ({ useDocsSaves: () => ({ saveTranslation: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const { LanguageLabels } = await import("./language-labels");

/** Settings → Languages → a language's Labels: each label's row and dialog. */

const roots: Root[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  document.body.replaceChildren();
});

const mount = () => {
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  roots.push(root);
  return { box, root };
};
const german = (keepUpToDate: boolean, translation: string | null = "Preise") => ({ language: "de", native: "Deutsch", texts: [{ text: "Pricing", translation }], keepUpToDate });
type Labels = Parameters<typeof LanguageLabels>[0];
const labels = (props: Partial<Labels>) => h(LanguageLabels, { projectSlug: "acme", defaultName: "English", ai: true, navigation: null, widget: null, docsHome: null, ...props });

test("opened again, the dialog's Keep up to date is the row's as it is now, not as it was the last time it opened", async () => {
  const { root } = mount();
  const render = (keepUpToDate: boolean) => act(async () => root.render(labels({ navigation: german(keepUpToDate) })));
  const edit = () => document.querySelector<HTMLButtonElement>('button[aria-label="Edit Navigation"]')!;
  const keep = () => document.querySelector<HTMLInputElement>('[role="dialog"] input[type="checkbox"]')!;
  const cancel = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) => button.textContent === "Cancel")!;
  await render(true);
  await act(async () => edit().click());
  expect(keep().checked).toBe(true);
  await act(async () => cancel().click());
  // Saved as the team's own elsewhere (another tab): this page's refresh brings it.
  await render(false);
  await act(async () => edit().click());
  expect(keep().checked).toBe(false);
});

test("kept up to date with nothing made yet: being translated while AI can make it, else not translated", async () => {
  const { box, root } = mount();
  const render = (ai: boolean) => act(async () => root.render(labels({ navigation: german(true, null), ai })));
  await render(true);
  expect(box.textContent).toContain("Being translated: readers see the English labels");
  await render(false);
  expect(box.textContent).toContain("Not translated: readers see the English labels");
});

test("saving sends only the labels changed: one not translated when the dialog opened stays out, never sent as one to remove", async () => {
  const { root } = mount();
  const row = { language: "de", native: "Deutsch", texts: [{ text: "Pricing", translation: "Preise" }, { text: "Status", translation: null }], keepUpToDate: false };
  await act(async () => root.render(labels({ navigation: row })));
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Edit Navigation"]')!.click());
  const pricing = document.querySelector<HTMLInputElement>('[role="dialog"] input[name="text-0"]')!;
  // Typed, as a browser does: the value set, then its input event.
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(pricing, "Tarife");
    pricing.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => document.querySelector<HTMLFormElement>('[role="dialog"] form')!.requestSubmit());
  expect(mutate).toHaveBeenCalledWith({ project: "acme", language: "de", keepUpToDate: false, texts: { Pricing: "Tarife" } });
});

test("the widget's dialog sends only its words changed too", async () => {
  const { root } = mount();
  const row = { language: "de", native: "Deutsch", texts: [{ text: "Help", translation: null }, { text: "Status", translation: "Status" }], keepUpToDate: false };
  await act(async () => root.render(labels({ widget: row })));
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Edit Widget"]')!.click());
  const status = document.querySelector<HTMLInputElement>('[role="dialog"] input[name="text-1"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(status, "Statusseite");
    status.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => document.querySelector<HTMLFormElement>('[role="dialog"] form')!.requestSubmit());
  expect(widgetMutate).toHaveBeenCalledWith({ project: "acme", language: "de", keepUpToDate: false, texts: { Status: "Statusseite" } });
});

test("the help center home's untranslated row names what readers see: its title, its subtitle, or both, as the team wrote them", async () => {
  const { box, root } = mount();
  const waiting = { language: "de", native: "Deutsch", name: null, description: null, keepUpToDate: false };
  const render = (own: { title: boolean; subtitle: boolean }) => act(async () => root.render(labels({ docsHome: { ...waiting, own }, ai: false })));
  // A subtitle alone: above it, readers see the portal's own heading in their language.
  await render({ title: false, subtitle: true });
  expect(box.textContent).toContain("Not translated: readers see the English subtitle");
  await render({ title: true, subtitle: false });
  expect(box.textContent).toContain("Not translated: readers see the English title");
  await render({ title: true, subtitle: true });
  expect(box.textContent).toContain("Not translated: readers see the English title and subtitle");
});
