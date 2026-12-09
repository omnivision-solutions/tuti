// @vitest-environment happy-dom
import { act, createElement as h, useContext, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

import type { Doc } from "@tuti/content";
import { toast } from "sonner";

let answer: (result: object) => void = () => {};
// The editor's Draft with AI, through the router (changelog.draft): answered when the test says.
const draft = vi.fn(() => new Promise<object>((resolve) => (answer = resolve)));
vi.mock("@/components/trpc", async (original) => ({ ...(await original<object>()), useTRPCClient: () => ({ changelog: { draft: { mutate: draft } } }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const { ChangelogEntryActions, ChangelogForm, ChangelogSaving, ChangelogSavingContext } = await import("./changelog");

afterEach(() => document.body.replaceChildren());

const entry = (text: string) => ({
  number: 7,
  title: "Dark mode",
  content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] } as Doc,
  tags: [],
  groups: [],
  posts: [],
  published: false,
  cover: null,
  told: null,
  announced: false,
  emailedSubscribers: false,
  subscribersLeft: 0,
  subscribersSent: 0,
});

test("Draft with AI's new text makes the form again: the keyboard's focus ends on the new Ask AI, even when the dialog gave it to the old one first; its instructions go with it, then the box is empty; they stay through a Cancel or a failed draft", async () => {
  let openDraft = () => {};
  // Ask AI's dialog opens Draft with AI's (saving.setDrafting), as "Draft with AI…" in it does.
  function Opener() {
    const saving = useContext(ChangelogSavingContext);
    useEffect(() => {
      openDraft = () => saving?.setDrafting(true);
    }, [saving]);
    return null;
  }
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  // The page keys the form by its title and text (changelog/[number]/page.tsx): new text, a new form.
  const render = (text: string) =>
    act(async () =>
      root.render(
        h(
          ChangelogSaving,
          null,
          h(Opener),
          h(ChangelogEntryActions, { projectSlug: "acme", number: 7, title: "Dark mode", published: false, postCount: 0, subscribers: 0, emails: 0, canDraftWithAi: true, part: "publish" }),
          h(ChangelogForm, { key: text, projectSlug: "acme", entry: entry(text), posts: [], mediaUrls: null, canAskAi: true }),
        ),
      ),
    );
  await render("Notes from the pull requests");
  const old = document.getElementById("ask-ai")!;
  old.focus();
  await act(async () => openDraft());
  // Instructions typed in its box (as React hears typing: the value, then an input event).
  const type = async (text: string) => {
    const box = document.querySelector<HTMLTextAreaElement>("#draft-instructions-7")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const button = (name: string) => [...document.querySelectorAll("button")].find((button) => button.textContent === name)!;
  const instructions = () => document.querySelector<HTMLTextAreaElement>("#draft-instructions-7")!.value;
  await type("  Lead with the dark theme ");
  // Cancelled, they're still there when it opens again.
  await act(async () => button("Cancel").click());
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  await act(async () => openDraft());
  expect(instructions()).toBe("  Lead with the dark theme ");
  // A draft that fails keeps them too, for another try.
  draft.mockImplementationOnce(() => Promise.reject(new Error("Bad gateway")));
  await act(async () => button("Generate draft").click());
  expect(toast.error).toHaveBeenCalled();
  expect(instructions()).toBe("  Lead with the dark theme ");
  const generate = button("Generate draft");
  await act(async () => generate.click());
  // The draft is written and the dialog closes, giving the focus back to Ask AI, before the page has the new text.
  await act(async () => answer({}));
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(document.activeElement).toBe(old);
  // Then the new text comes: the form (and its Ask AI) is made again.
  await render("A darker look");
  const now = document.getElementById("ask-ai")!;
  expect(now).not.toBe(old);
  expect(document.activeElement).toBe(now);
  expect(draft).toHaveBeenCalledWith({ project: "acme", number: 7, instructions: "Lead with the dark theme" });
  // Used, they're gone: the next draft doesn't send them again unasked.
  await act(async () => openDraft());
  expect(document.querySelector<HTMLTextAreaElement>("#draft-instructions-7")!.value).toBe("");
});
