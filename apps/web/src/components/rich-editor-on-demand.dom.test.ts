// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

// As Next.js resolves it for the app's pages (it suspends); its plain entry is the pages router's.
vi.mock("next/dynamic", async () => ({ ...(await import("next/dist/shared/lib/app-dynamic")) }));
const router = { refresh: () => {}, push: () => {} };
vi.mock("next/navigation", () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams(), usePathname: () => "/widget" }));
const created = vi.fn<(post: object) => Promise<object>>(async () => ({}));
const client = { posts: { create: { mutate: created }, similar: { mutate: async () => ({ posts: [] }) } } };
vi.mock("@/components/trpc", () => ({ useTRPCClient: () => client, widgetCall: () => ({}), errorMessage: String }));
const fetched = vi.fn();
vi.mock("@/components/rich-editor", () => {
  fetched();
  throw new Error("Failed to load chunk");
});

const { RichEditorOnDemand } = await import("./rich-editor-on-demand");
const { CommentForm } = await import("./comment-form");
const { NewPostForm } = await import("./new-post-form");
const { PortalIntl } = await import("./portal-language");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const doc = (...lines: string[]) => ({ type: "doc" as const, content: lines.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })) });

test("while the editor's script can't be fetched a box says which field is coming; after three tries it's a plain one for as long as the page is open, sending each line as a paragraph, in a post and a comment, their draft kept, and a text being edited that has no formatting; a formatted one isn't touched: it says to reload the page, its Save held", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const commented = vi.fn(async (_prev: object, form: FormData) => ({ got: form.get("content") }) as object);
  const saved = vi.fn((event: { preventDefault(): void }) => event.preventDefault());
  const formatted = { type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text: "Bold", marks: [{ type: "bold" }] }] }] };
  // Its keys in the database's order.
  const fromDatabase = { type: "doc" as const, content: ["Thanks!", "Works now."].map((text) => ({ type: "paragraph", content: [{ text, type: "text" }] })) };
  // A draft from before, in plain words: the plain box takes it up.
  window.sessionStorage.setItem("tuti:comment-draft:p", JSON.stringify(doc("Kept from before")));
  const page = document.body.appendChild(document.createElement("div"));
  const root = createRoot(page);
  await act(async () =>
    root.render(
      h(PortalIntl, {
        language: "en",
        teamLanguage: "en",
        children: [
          h("div", { key: "post", id: "post" }, h(NewPostForm, { projectSlug: "acme", boardSlug: "ideas", mediaUrls: null, boxed: true })),
          h("div", { key: "comment", id: "comment" }, h(CommentForm, { postId: "p", action: commented, signedIn: true, docked: true })),
          h("form", { key: "edit", id: "edit", onSubmit: saved }, h("button", { type: "submit" }), h(RichEditorOnDemand, { profile: "comment", name: "content", label: "Edit your comment", initial: formatted })),
          h("form", { key: "plain", id: "plain" }, h(RichEditorOnDemand, { profile: "comment", name: "content", label: "Edit your reply", initial: fromDatabase, onCreate: (box) => box.commands.focus("end") })),
        ],
      }),
    ),
  );
  const part = (id: string) => {
    const root = page.querySelector(`#${id}`)!;
    const status = root.querySelector("[role=status]");
    return { status, says: status?.textContent, box: root.querySelector("textarea"), send: () => act(async () => root.querySelector<HTMLButtonElement>("button[type=submit]")!.click()) };
  };
  // Failed at once: its next try is set, beside the timers that show the four boxes' words (vi.waitFor would move the clock).
  while (vi.getTimerCount() < 5) await act(async () => void (await new Promise((resolve) => setImmediate(resolve))));
  expect(["post", "comment", "edit"].map((id) => part(id).says)).toEqual(["Details…", "Comment…", "Edit your comment…"]);
  expect(part("post").status!.classList).toContain("sr-only");
  await later(1000);
  expect(part("post").status!.classList).not.toContain("sr-only");
  await later(4999);
  expect(page.querySelector("textarea")).toBeNull();
  const focused: (string | null)[] = [];
  page.addEventListener("focusin", (event) => focused.push((event.target as Element).getAttribute("role")));
  await later(1);
  const tries = fetched.mock.calls.length;

  const type = (id: string, text: string) =>
    act(async () => {
      const box = part(id).box!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
  expect([part("post").box!.getAttribute("aria-label"), part("comment").box!.getAttribute("aria-label")]).toEqual(["Details", "Comment"]);
  await act(async () => void (page.querySelector<HTMLInputElement>("[name=title]")!.value = "Export"));
  await type("post", "As CSV.\n\nAnd JSON.");
  await part("post").send();
  expect(JSON.parse(String((created.mock.calls[0]![0] as { content: string }).content))).toEqual(doc("As CSV.", "And JSON."));

  expect(part("comment").box!.value).toBe("Kept from before");
  await type("comment", "Yes please");
  expect(JSON.parse(window.sessionStorage.getItem("tuti:comment-draft:p")!)).toEqual(doc("Yes please"));
  await part("comment").send();
  expect(JSON.parse(String(commented.mock.calls[0]![1].get("content")))).toEqual(doc("Yes please"));

  const plain = () => JSON.parse(String(new FormData(page.querySelector<HTMLFormElement>("#plain")!).get("content")));
  // An edit's focus as its box comes: the formatted one's on its note, then the plain one's in its box, after what's there.
  expect(focused).toEqual(["alert", "textbox"]);
  expect(document.activeElement).toBe(part("plain").box);
  expect(part("plain").box!.selectionStart).toBe("Thanks!\nWorks now.".length);
  expect([part("plain").box!.value, plain()]).toEqual(["Thanks!\nWorks now.", doc("Thanks!", "Works now.")]);
  await type("plain", "Thanks, all.");
  expect(plain()).toEqual(doc("Thanks, all."));

  expect([part("edit").box, part("edit").status]).toEqual([null, null]);
  const note = page.querySelector<HTMLElement>("#edit [role=alert]")!;
  expect(note.textContent).toContain("Reload the page to edit it");
  await part("edit").send();
  expect(saved).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(note);
  expect(JSON.parse(String(new FormData(page.querySelector<HTMLFormElement>("#edit")!).get("content")))).toEqual(formatted);
  await later(60_000);
  expect(fetched).toHaveBeenCalledTimes(tries);
  await act(async () => root.unmount());
  vi.useRealTimers();
});
