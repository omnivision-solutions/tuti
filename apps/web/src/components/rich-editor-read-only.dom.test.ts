// @vitest-environment happy-dom
import { MESSAGES } from "@tuti/shared/messages";
import { NextIntlClientProvider } from "next-intl";
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

vi.mock("@/server/rewrite", () => ({ rewriteText: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
vi.mock("@/lib/upload-image", () => ({ uploadImage: vi.fn(), uploadFile: vi.fn() }));
vi.mock("@/server/images", () => ({ generateImage: vi.fn() }));
vi.mock("@/components/trpc", () => ({ useTRPCClient: () => ({}) }));

const { RichEditor } = await import("./rich-editor");

/** A comment box locked while its save is in flight (`readOnly`), and unlocked after. */

const roots: Root[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  document.body.replaceChildren();
});

test("locked, the box is read-only and says so, stays in the Tab order and keeps the keyboard; unlocked, it's editable again", async () => {
  const form = document.body.appendChild(document.createElement("form"));
  const root = createRoot(form);
  roots.push(root);
  const render = (readOnly: boolean) =>
    act(async () =>
      root.render(
        h(NextIntlClientProvider, { locale: "en", messages: MESSAGES.en, timeZone: "UTC" } as never, h(RichEditor, { profile: "comment", name: "content", label: "Comment", readOnly })),
      ),
    );
  await render(false);
  const box = await vi.waitFor(() => form.querySelector<HTMLElement>("[role=textbox]")!);
  const before = box.getAttribute("tabindex");
  box.focus();

  await render(true);
  expect([box.getAttribute("contenteditable"), box.getAttribute("aria-readonly"), box.getAttribute("tabindex")]).toEqual(["false", "true", "0"]);
  expect(document.activeElement).toBe(box);

  await render(false);
  expect([box.getAttribute("contenteditable"), box.getAttribute("aria-readonly"), box.getAttribute("tabindex")]).toEqual(["true", null, before]);
});
