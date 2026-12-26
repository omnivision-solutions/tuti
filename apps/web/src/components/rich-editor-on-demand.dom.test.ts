// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

// As Next.js resolves it for the app's pages (it suspends); its plain entry is the pages router's.
vi.mock("next/dynamic", async () => ({ ...(await import("next/dist/shared/lib/app-dynamic")) }));
let online = false;
const fetched = vi.fn();
vi.mock("@/components/rich-editor", () => {
  fetched();
  if (!online) {
    throw new Error("Failed to load chunk");
  }
  return { RichEditor: ({ name }: { name: string }) => h("input", { name, value: "the editor's", readOnly: true }) };
});

const { RichEditorOnDemand } = await import("./rich-editor-on-demand");
const { PortalIntl } = await import("./portal-language");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("while its editor's script can't be fetched a form stays, sending the text it was opened with, its box naming the field that's coming (seen once it takes long), and after a few tries offering to try again (the file may be gone since a deploy); the editor comes once it can", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  const initial = { type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text: "Works for me" }] }] };
  const form = document.body.appendChild(document.createElement("form"));
  const root = createRoot(form);
  await act(async () => root.render(h(PortalIntl, { language: "en", teamLanguage: "en", children: h(RichEditorOnDemand, { profile: "comment", name: "content", label: "Comment", initial }) })));
  const status = () => form.querySelector("[role=status]")!;
  expect(status().textContent).toBe("Comment…");
  expect(status().classList).toContain("sr-only");
  // The fetch failed, and is waiting to try again.
  await vi.waitUntil(() => vi.getTimerCount() > 0, { interval: 1 });
  expect(fetched).toHaveBeenCalled();
  expect(JSON.parse(String(new FormData(form).get("content")))).toEqual(initial);
  expect(form.querySelector("button")).toBeNull();
  await vi.waitUntil(async () => {
    await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
    return form.querySelector("button");
  });
  expect(status().textContent).toBe("Comment…Try again");
  expect(status().classList).not.toContain("sr-only");
  expect(fetched.mock.calls.length).toBeGreaterThanOrEqual(3);
  online = true;
  await vi.waitUntil(async () => {
    await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
    return form.querySelector("[readonly]");
  });
  expect(new FormData(form).getAll("content")).toEqual(["the editor's"]);
  await act(async () => root.unmount());
  vi.useRealTimers();
});
