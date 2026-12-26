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
const { GuestFields } = await import("./guest-details");
const { ScreenshotAttach } = await import("./screenshot-attach");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const initial = { type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text: "Works for me" }] }] };

test("while its editor's script can't be fetched a form stays, sending the text it was opened with, its box naming the field that's coming (seen once it takes long); after three tries it offers to read the page again (the file may be gone since a deploy), a typed title kept, the browser asking first while the form holds more; the editor comes once it can", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  const form = document.body.appendChild(document.createElement("form"));
  const root = createRoot(form);
  const show = (shot: { blob: Blob; url: string } | null) =>
    act(async () =>
      root.render(
        h(PortalIntl, {
          language: "en",
          teamLanguage: "en",
          children: [
            h("input", { key: "title", name: "title", defaultValue: "Export & import" }),
            h(RichEditorOnDemand, { key: "content", profile: "comment", name: "content", label: "Comment", initial }),
            h(GuestFields, { key: "guest" }),
            h(ScreenshotAttach, { key: "shot", shot, onShot: () => {}, onEditing: () => {}, busy: false }),
          ],
        }),
      ),
    );
  await show(null);
  const box = () => {
    const status = form.querySelector("[role=status]")!;
    return { says: status.textContent, seen: !status.classList.contains("sr-only") };
  };
  const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  // Failed at once: its next try is set, beside the timer that shows the box's words (vi.waitFor would move the clock).
  while (vi.getTimerCount() < 2) await act(async () => void (await new Promise((resolve) => setImmediate(resolve))));
  expect(box()).toEqual({ says: "Comment…", seen: false });
  expect(JSON.parse(String(new FormData(form).get("content")))).toEqual(initial);
  await later(1000);
  expect(box()).toEqual({ says: "Comment…", seen: true });
  // Tried again after 2 seconds, then 4 (then 8).
  const tries = fetched.mock.calls.length;
  await later(1000);
  expect(fetched).toHaveBeenCalledTimes(tries + 1);
  await later(3999);
  expect(fetched).toHaveBeenCalledTimes(tries + 1);
  expect(box().says).toBe("Comment…");
  await later(1);
  expect(fetched).toHaveBeenCalledTimes(tries + 2);
  expect(box().says).toBe("Comment…Try again");
  /** Try again pressed, then the page being left, as its reload does: whether the browser is told to ask first. */
  const press = () => act(async () => form.querySelector<HTMLButtonElement>("[role=status] button")!.click());
  const asks = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  expect(asks()).toBe(false);
  await press();
  expect(reload).toHaveBeenCalledOnce();
  expect(new URL(window.location.href).searchParams.get("title")).toBe("Export & import");
  expect(asks()).toBe(false);
  // Reading the page again would lose a guest's name, or a screenshot: asked at each press, and never for leaving otherwise.
  const name = form.querySelector<HTMLInputElement>("[name=guestName]")!;
  name.value = "Ada";
  for (let pressed = 0; pressed < 2; pressed++) {
    await press();
    expect([asks(), asks()]).toEqual([true, false]);
    expect(box().says).toBe("Comment…Try again");
  }
  name.value = "";
  await show({ blob: new Blob(), url: "blob:shot" });
  await press();
  expect(asks()).toBe(true);
  await press();
  online = true;
  await later(8000);
  expect(new FormData(form).getAll("content")).toEqual(["the editor's"]);
  // Gone with its button.
  expect(asks()).toBe(false);
  await act(async () => root.unmount());
  vi.useRealTimers();
});
