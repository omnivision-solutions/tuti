// @vitest-environment happy-dom
import { act, createContext, createElement as h, startTransition, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { TRPCClientError } from "@trpc/client";

// The version's Save and Keep up to date, as each is answered here: what a save sent (the form) and a Keep's switch,
// answered `{ version }` or `{ error, changed? }` as the editor reads them.
const saveChangelogVersion = vi.fn();
const keepChangelogVersionUpToDate = vi.fn();
/** changelog.saveTranslation through /api/trpc: a save (its form's fields) or a Keep up to date, answered by the fakes above. */
const saveTranslation = vi.fn(async (input: { project: string; number: number; language: string; title?: string; content?: unknown; version: string; keepUpToDate?: boolean }) => {
  const form = new FormData();
  for (const [name, value] of Object.entries({ title: input.title, content: input.content, version: input.version })) {
    if (value !== undefined) form.set(name, String(value));
  }
  const answer = (await (input.keepUpToDate === undefined
    ? saveChangelogVersion(input.project, input.number, input.language, {}, form)
    : keepChangelogVersionUpToDate(input.project, input.number, input.language, input.keepUpToDate, input.version))) as { version?: string; error?: string; changed?: boolean };
  if (answer.error) {
    // Refused as the router refuses: its message, and the operation's code ("changed": changed meanwhile).
    throw Object.assign(new TRPCClientError(answer.error), { shape: { message: answer.error }, data: { code: answer.changed ? "changed" : "refused" } });
  }
  return { version: answer.version };
});
// The editor's saving context (its Save in the top bar says when it's saving), without the rest of the changelog editor.
const setPending = vi.fn();
const ChangelogSavingContext = createContext<{ setPending: (pending: boolean) => void } | null>(null);
vi.mock("@/components/changelog", () => ({ ChangelogSavingContext, ChangelogSaveButton: () => null }));
const router = { refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("next/link", () => ({ default: ({ href, ...props }: { href: string }) => h("a", { href, ...props }) }));
vi.mock("@/components/trpc", async (original) => ({ ...(await original<object>()), useTRPCClient: () => ({ changelog: { saveTranslation: { mutate: saveTranslation } } }) }));
// The editor's Ask AI (its server action reads the app's addresses as it loads): unused here, and kept offline.
const uploadImage = vi.fn();
vi.mock("@/lib/upload-image", () => ({ uploadImage, uploadFile: vi.fn() }));
const toast = Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() });
vi.mock("sonner", () => ({ toast }));

const { ArticleVersionSave, ChangelogEntryVersionEditor } = await import("./changelog-languages");
const { versionFormKey, versionTextKey } = await import("@/lib/changelog-versions");
type VersionView = import("./changelog-languages").VersionView;
const { forgetPageTries } = await import("./rich-editor");

/** A changelog entry's version form (the language pill's other languages): saving, Keep up to date, and what they keep. */

const roots: Root[] = [];
/** The images' addresses the page passes (its media map), for the next render. */
let shownMedia: Record<string, string> | null = null;
beforeEach(() => {
  saveChangelogVersion.mockReset();
  keepChangelogVersionUpToDate.mockReset();
  // Its calls counted from each test's own start (its answers come from the two fakes above, reset too).
  saveTranslation.mockClear();
  setPending.mockReset();
  shownMedia = null;
  router.refresh.mockReset();
  toast.error.mockReset();
});
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  document.body.replaceChildren();
  forgetPageTries();
});

const doc = { type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text: "Wechsle das Design." }] }] };
const languages = [
  { code: "en", name: "English", state: "default" as const, href: "/app/acme/changelog/1" },
  { code: "de", name: "Deutsch", state: "current" as const, href: "/app/acme/changelog/1?language=de" },
];
const view: VersionView = { code: "de", name: "Deutsch", state: "current", keepUpToDate: true, version: "v1", waiting: null, title: "Dunkler Modus", content: doc, own: true };

async function form(props: Partial<typeof view> = {}, extra: Record<string, unknown> = {}) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const render = (changes: Partial<typeof view>) =>
    act(async () =>
      root.render(
        // In Strict Mode, as Next renders the app in development: state initializers and effects run twice.
        h(StrictMode, null, h(
          ChangelogSavingContext,
          { value: { setPending } },
          // Keyed as the page keys it (versionFormKey, versionTextKey), so a re-render here remounts the form exactly where the page would.
          h(ChangelogEntryVersionEditor, {
            key: versionFormKey({ ...view, ...changes }),
            formKey: versionTextKey({ ...view, ...changes }),
            projectSlug: "acme",
            // The entry and the language, as the page passes them.
            number: 1,
            language: "de",
            defaultName: "English",
            view: { ...view, ...changes },
            mediaUrls: shownMedia,
            languages,
            ...extra,
          }),
        )),
      ),
    );
  await render(props);
  return { render };
}

const title = () => document.querySelector<HTMLInputElement>('input[name="title"]')!;
const keep = () => document.querySelector<HTMLInputElement>('[role="switch"]')!;
const type = (input: HTMLInputElement, value: string) => {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const submit = () => act(async () => void document.querySelector("form")!.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true })));

/** The page's refresh, as Next's: a transition pending until the new page is in (until the returned `refreshed()`). */
const holdRefresh = () => {
  const pending: (() => void)[] = [];
  router.refresh.mockImplementation(() => startTransition(() => new Promise<void>((resolve) => void pending.push(resolve))));
  return { refreshed: () => pending.splice(0).forEach((resolve) => resolve()) };
};
const token = () => document.querySelector<HTMLInputElement>('input[name="version"]')!.value;

test("a Publish that took new translations goes on from the saved version only with the page's refresh: typing in between stays against what was shown, so saving it is refused as changed", async () => {
  const held = holdRefresh();
  // The publish answers when the test says, refreshing first (AGENTS.md), as ArticleVersionEditor's does.
  let answer = () => {};
  saveChangelogVersion.mockImplementation(() => new Promise((resolve) => (answer = () => {
    router.refresh();
    resolve({ version: "v2" });
  })));
  const { render: rerender } = await form();
  type(title(), "Dunkler Modus für alle");
  // Publish, taking the new translation of a section behind (it replaces what was sent there).
  const box = document.querySelector("form")!;
  for (const [name, value] of [["intent", "publish"], ["take", "Billing\u001f0"]]) {
    const field = document.createElement("input");
    field.type = "hidden";
    field.name = name;
    field.value = value;
    box.append(field);
  }
  await submit();
  // Typed while the publish is on its way.
  type(title(), "Dunkler Modus für alle, getippt");
  await act(async () => answer());
  // Answered, its refresh still on its way: the form still says the version it showed.
  expect(token()).toBe("v1");
  await act(async () => held.refreshed());
  // The page read again with the taken translation (new text: the form mounted afresh, carrying the typing): saved, it
  // goes with the token it was typed against, and the server refuses it as changed.
  saveChangelogVersion.mockImplementation(async (_project, _number, _language, _state, data: FormData) =>
    data.get("version") === "v2" ? { version: "v3" } : { error: "It changed since you opened it" },
  );
  await rerender({ version: "v2", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Neu übersetzt." }] }] } });
  expect(title().value).toBe("Dunkler Modus für alle, getippt");
  for (const name of ["intent", "take"]) document.querySelector(`input[name="${name}"]`)?.remove();
  await submit();
  expect((saveChangelogVersion.mock.calls.at(-1)![4] as FormData).get("version")).toBe("v1");
  expect(document.body.textContent).toContain("It changed since you opened it");
});

test("a plain Save goes on from the saved version at once: typed before its refresh lands, the next Save goes through", async () => {
  const held = holdRefresh();
  saveChangelogVersion.mockImplementation(async () => {
    router.refresh();
    return { version: "v2" };
  });
  await form();
  type(title(), "Dunkler Modus für alle");
  await submit();
  // Answered, its refresh still on its way: typed again, and saved again from the saved version.
  expect(token()).toBe("v2");
  type(title(), "Dunkler Modus für alle, jetzt");
  await submit();
  expect((saveChangelogVersion.mock.calls[1]![4] as FormData).get("version")).toBe("v2");
  // (Its refreshes let go: a pending transition would hold up the next test's.)
  await act(async () => held.refreshed());
});

test("a failed save keeps what was typed and says why; the top bar's Save shows it's saving meanwhile", async () => {
  let answer = (_: unknown) => {};
  saveChangelogVersion.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await form();
  type(title(), "Dunkler Modus für alle");
  await submit();
  expect(setPending).toHaveBeenLastCalledWith(true);
  // The version read goes with it.
  expect((saveChangelogVersion.mock.calls[0]![4] as FormData).get("version")).toBe("v1");
  await act(async () => answer({ error: "It or the entry changed since you opened it" }));
  expect(setPending).toHaveBeenLastCalledWith(false);
  expect(title().value).toBe("Dunkler Modus für alle");
  expect(document.body.textContent).toContain("It or the entry changed since you opened it");
  // Refused, nothing changed: the page isn't read again.
  expect(router.refresh).not.toHaveBeenCalled();
});

test("a save and a Keep up to date that land read the page again, as their server actions did", async () => {
  saveChangelogVersion.mockResolvedValue({ version: "v2" });
  keepChangelogVersionUpToDate.mockResolvedValue({ version: "v3" });
  await form();
  type(title(), "Dunkler Modus für alle");
  await submit();
  expect(router.refresh).toHaveBeenCalledTimes(1);
  await act(async () => keep().click());
  expect(keepChangelogVersionUpToDate).toHaveBeenCalled();
  expect(router.refresh).toHaveBeenCalledTimes(2);
});

test("a Keep up to date asked for while a save is on its way waits for it: one at a time, in the order asked", async () => {
  let answer = (_: unknown) => {};
  saveChangelogVersion.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  // The save before it changed the text: from the token it was asked from, it's refused as changed meanwhile.
  keepChangelogVersionUpToDate.mockResolvedValue({ error: "It or the entry changed since you opened it", changed: true });
  await form();
  type(title(), "Dunkler Modus für alle");
  await submit();
  await act(async () => keep().click());
  // Not sent while the save is on its way: it could land first, and the save's answer would undo it.
  expect(saveTranslation).toHaveBeenCalledTimes(1);
  expect(keepChangelogVersionUpToDate).not.toHaveBeenCalled();
  await act(async () => answer({ version: "v2" }));
  expect(saveTranslation).toHaveBeenCalledTimes(2);
  // From the token it was asked from, never one the save answered: what Keep up to date's confirmation accounted for. The
  // text changed since, so it's refused and says so, the switch put back (never a translation over the text just written).
  expect(keepChangelogVersionUpToDate).toHaveBeenCalledWith("acme", 1, "de", false, "v1");
  expect(keep().checked).toBe(true);
  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("It changed meanwhile"));
});

test("Keep up to date follows what's saved, and unsaved edits stay as it changes", async () => {
  keepChangelogVersionUpToDate.mockResolvedValue({ version: "v-kept" });
  const { render } = await form();
  expect(keep().checked).toBe(true);
  type(title(), "Noch nicht gespeichert");
  keep().focus();
  await act(async () => keep().click());
  expect(keepChangelogVersionUpToDate).toHaveBeenCalledWith("acme", 1, "de", false, "v1");
  // The page's next read: saved off, the same text.
  await render({ keepUpToDate: false, version: "v2" });
  expect(keep().checked).toBe(false);
  // The same switch: keyboard focus stays on it.
  expect(document.activeElement).toBe(keep());
  expect(title().value).toBe("Noch nicht gespeichert");
  // The page's new read (the entry or the product setting changed meanwhile, the text didn't): a save goes with the token
  // its own toggle got back, not the page's, so the server refuses an edit made before a change it didn't see.
  expect(document.querySelector<HTMLInputElement>('input[name="version"]')!.value).toBe("v-kept");
  // Turned on elsewhere (a teammate), then off by a save of this text: the switch shows the server's value each time.
  await render({ keepUpToDate: true, version: "v3" });
  expect(keep().checked).toBe(true);
  await render({ keepUpToDate: false, version: "v4" });
  expect(keep().checked).toBe(false);
});

test("turning Keep up to date on over a draft saved and not published asks first: it's the team's text too", async () => {
  await form({ state: "unwritten", keepUpToDate: false, own: true });
  await act(async () => keep().click());
  expect(keepChangelogVersionUpToDate).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Translate it again?");
});

test("turning Keep up to date on over the team's own text asks first", async () => {
  keepChangelogVersionUpToDate.mockResolvedValue({ version: "v-kept" });
  await form({ state: "written", keepUpToDate: false });
  await act(async () => keep().click());
  expect(keepChangelogVersionUpToDate).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Translate it again?");
  const button = [...document.querySelectorAll("button")].find((each) => each.textContent === "Translate again")!;
  await act(async () => button.click());
  expect(keepChangelogVersionUpToDate).toHaveBeenCalledWith("acme", 1, "de", true, "v1");
});

test("a save that leaves the text as it was is what the next save goes from; the switch ignores changes while it saves, keeping focus", async () => {
  saveChangelogVersion.mockResolvedValueOnce({ version: "v2" }).mockResolvedValueOnce({ version: "v3" });
  await form({ state: "setting", keepUpToDate: false });
  // Saved unchanged (to clear the product setting's mark), then again: the second goes with the first's new token.
  await submit();
  await submit();
  expect((saveChangelogVersion.mock.calls[1]![4] as FormData).get("version")).toBe("v2");
  let answer = (_: unknown) => {};
  keepChangelogVersionUpToDate.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await form({ code: "de", keepUpToDate: true });
  const second = document.querySelectorAll<HTMLInputElement>('[role="switch"]')[1]!;
  second.focus();
  await act(async () => second.click());
  expect(second.disabled).toBe(false);
  expect(second.getAttribute("aria-disabled")).toBe("true");
  await act(async () => second.click());
  expect(keepChangelogVersionUpToDate).toHaveBeenCalledTimes(1);
  await act(async () => answer({}));
  expect(document.activeElement).toBe(second);
});

test("the switch goes from the page's latest read, not the token the text was loaded with; refused as changed, it says so and goes back", async () => {
  keepChangelogVersionUpToDate.mockResolvedValueOnce({ error: "changed", changed: true }).mockResolvedValueOnce({ version: "v-on" });
  // No text of the team's (`own` false): turning it on doesn't ask first, so the toggle goes straight to the server.
  const { render } = await form({ keepUpToDate: false, state: "current", own: false });
  // The English edited since, the page read again: a new token, the same text.
  await render({ keepUpToDate: false, state: "translating", version: "v2", own: false });
  await act(async () => keep().click());
  expect(keepChangelogVersionUpToDate).toHaveBeenLastCalledWith("acme", 1, "de", true, "v2");
  // Nothing typed (the switch's own click isn't an edit): the page is read again.
  expect(router.refresh).toHaveBeenCalledTimes(1);
  expect(toast.error).toHaveBeenCalledWith("It changed meanwhile: shown as it is now. Try again.");
  expect(keep().checked).toBe(false);
  // The page read again (the action refreshed it): the next try goes from that read.
  await render({ keepUpToDate: false, state: "translating", version: "v3", own: false });
  await act(async () => keep().click());
  expect(keepChangelogVersionUpToDate).toHaveBeenLastCalledWith("acme", 1, "de", true, "v3");
  expect(keep().checked).toBe(true);
  // Nothing typed: Save goes from the newest read, here the one its own toggle got back.
  expect(document.querySelector<HTMLInputElement>('input[name="version"]')!.value).toBe("v-on");
});

test("Keep up to date goes on from the new version at once: typed before its refresh lands, the next Save goes through", async () => {
  const held = holdRefresh();
  keepChangelogVersionUpToDate.mockImplementation(async () => {
    router.refresh();
    return { version: "v2" };
  });
  saveChangelogVersion.mockResolvedValue({ version: "v3" });
  await form();
  await act(async () => keep().click());
  // Answered, its refresh still on its way: typed, and saved from the switch's version.
  type(title(), "Dunkler Modus für alle");
  await submit();
  expect((saveChangelogVersion.mock.calls[0]![4] as FormData).get("version")).toBe("v2");
  await act(async () => held.refreshed());
});

test("a first toggle (no version yet) gives Save the new version's token, so the next save isn't refused", async () => {
  keepChangelogVersionUpToDate.mockResolvedValue({ version: "v-made" });
  saveChangelogVersion.mockResolvedValue({ version: "v-saved" });
  await form({ state: "unwritten", keepUpToDate: false, version: "v-none", own: false });
  await act(async () => keep().click());
  expect(keepChangelogVersionUpToDate).toHaveBeenCalledWith("acme", 1, "de", true, "v-none");
  await submit();
  expect((saveChangelogVersion.mock.calls[0]![4] as FormData).get("version")).toBe("v-made");
});

test("a toggle's token is taken for Save only where the form's text goes from the read it acted on; edits from an older read keep its token", async () => {
  keepChangelogVersionUpToDate.mockResolvedValue({ version: "v-after" });
  saveChangelogVersion.mockResolvedValue({ version: "v-saved" });
  const { render } = await form({ keepUpToDate: true, version: "v1" });
  await act(async () => type(title(), "Bearbeitet"));
  // The English edited meanwhile: the page's new read, the form's text still from v1.
  await render({ keepUpToDate: true, version: "v2" });
  await act(async () => keep().click());
  expect(keepChangelogVersionUpToDate).toHaveBeenCalledWith("acme", 1, "de", false, "v2");
  await submit();
  // Still v1's: the server refuses an edit made before the English changed.
  expect((saveChangelogVersion.mock.calls[0]![4] as FormData).get("version")).toBe("v1");
});

test("a toggle refused as changed with edits typed keeps them: the page isn't read again over them", async () => {
  keepChangelogVersionUpToDate.mockResolvedValue({ error: "changed", changed: true });
  await form({ keepUpToDate: true });
  await act(async () => type(title(), "Korrigiert, nicht gespeichert"));
  await act(async () => keep().click());
  expect(router.refresh).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith("It changed meanwhile. Copy your edits, then reload.");
  expect(title().value).toBe("Korrigiert, nicht gespeichert");
  expect(keep().checked).toBe(true);
});

test("the version's language is on its title and text only, the default language's while it's still that text; the line and errors stay the app's", async () => {
  saveChangelogVersion.mockResolvedValue({ error: "It or the entry changed since you opened it" });
  await form();
  const text = () => document.querySelector('[role="textbox"][aria-label="What changed"]')!;
  expect(title().lang).toBe("de");
  expect(text().getAttribute("lang")).toBe("de");
  await submit();
  const error = [...document.querySelectorAll("p, div")].find((each) => each.textContent === "It or the entry changed since you opened it")!;
  expect(error.closest("[lang]")).toBeNull();
  expect(document.querySelectorAll("[lang]")).toHaveLength(2);
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  document.body.replaceChildren();
  await form({ state: "unwritten", keepUpToDate: false, own: false });
  expect(title().lang).toBe("en");
  expect(text().getAttribute("lang")).toBe("en");
});

test("an edit in the text that fires no input event (Enter, paste, drop) counts as typed: a refused toggle doesn't read the page again over it", async () => {
  keepChangelogVersionUpToDate.mockResolvedValue({ error: "changed", changed: true });
  await form({ keepUpToDate: true });
  const editor = (document.querySelector('[role="textbox"][aria-label="What changed"]') as HTMLElement & { editor: { commands: { insertContent: (text: string) => void } } }).editor;
  await act(async () => editor.commands.insertContent(" Neu."));
  await act(async () => keep().click());
  expect(router.refresh).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith("It changed meanwhile. Copy your edits, then reload.");
});

test("text typed while the toggle's request is on its way counts: its refusal doesn't read the page again over it", async () => {
  let answer = (_: unknown) => {};
  keepChangelogVersionUpToDate.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await form({ keepUpToDate: true });
  await act(async () => keep().click());
  await act(async () => type(title(), "Während der Anfrage getippt"));
  await act(async () => answer({ error: "changed", changed: true }));
  expect(router.refresh).not.toHaveBeenCalled();
  expect(title().value).toBe("Während der Anfrage getippt");
});

test("a form with nothing typed goes from the page's new read; one with edits keeps the token they were made from", async () => {
  saveChangelogVersion.mockResolvedValue({ version: "v-saved" });
  const { render } = await form({ version: "v1" });
  // The page read again (the English edited, say), the text the same: nothing typed, so Save goes from it.
  await render({ version: "v2" });
  await submit();
  expect((saveChangelogVersion.mock.calls[0]![4] as FormData).get("version")).toBe("v2");
  // Edited, then read again: the edit keeps the token it was made from, so the server refuses it.
  await act(async () => type(title(), "Bearbeitet"));
  await render({ version: "v3" });
  await submit();
  expect((saveChangelogVersion.mock.calls[1]![4] as FormData).get("version")).toBe("v-saved");
});

test("text shown in the version's place (its first translation on its way, or failing) carries the default language's lang", async () => {
  await form({ state: "waiting", keepUpToDate: true, own: false, title: "Dark mode" });
  expect(title().lang).toBe("en");
  expect(document.querySelector('[role="textbox"][aria-label="What changed"]')!.getAttribute("lang")).toBe("en");
});

test("text typed while a save is on its way stays unsaved: a later read's token isn't taken for it", async () => {
  let answer = (_: unknown) => {};
  saveChangelogVersion.mockReturnValueOnce(new Promise((resolve) => (answer = resolve))).mockResolvedValue({ version: "v-later" });
  const { render } = await form({ version: "v1" });
  await act(async () => type(title(), "Erste Fassung"));
  await submit();
  // Typed while the save is on its way.
  await act(async () => type(title(), "Zweite Fassung"));
  await act(async () => answer({ version: "v-saved" }));
  // The page reads again (the English edited, say): the form still has an unsaved edit, so it keeps its own save's token.
  await render({ version: "v-new" });
  await submit();
  expect((saveChangelogVersion.mock.calls[1]![4] as FormData).get("version")).toBe("v-saved");
});

test("typing while a save is on its way survives the page's next read, which shows what the save stored: the form isn't remounted", async () => {
  let answer = (_: unknown) => {};
  saveChangelogVersion.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  const { render } = await form({ version: "v1" });
  await act(async () => type(title(), "Gespeicherter Titel"));
  await submit();
  await act(async () => type(title(), "Gespeicherter Titel, weiter getippt"));
  await act(async () => answer({ version: "v-saved" }));
  // The page reads again after the save: the title and text it stored.
  await render({ version: "v-saved", title: "Gespeicherter Titel" });
  expect(title().value).toBe("Gespeicherter Titel, weiter getippt");
  // The carried draft goes from the save's token (its own save, not someone else's change): the next Save isn't refused.
  saveChangelogVersion.mockResolvedValueOnce({ version: "v-next" });
  await submit();
  expect((saveChangelogVersion.mock.calls.at(-1)![4] as FormData).get("version")).toBe("v-saved");
});

test("with nothing typed, a new read's title and text are set in place, and its token taken with them", async () => {
  saveChangelogVersion.mockResolvedValue({ version: "v-saved" });
  const { render } = await form({ version: "v1" });
  const editorText = () => document.querySelector('[role="textbox"][aria-label="What changed"]')!.textContent;
  // A teammate's save (or a translation) lands: its text comes with the new read.
  const newer = { type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text: "Neue Fassung." }] }] };
  await render({ version: "v2", title: "Neuer Titel", content: newer });
  expect(title().value).toBe("Neuer Titel");
  expect(editorText()).toContain("Neue Fassung.");
  // Set in place, not typed: Save goes from that read.
  await submit();
  expect((saveChangelogVersion.mock.calls[0]![4] as FormData).get("version")).toBe("v2");
});

test("a new read with an image mounts the form afresh, its image shown from the page's addresses", async () => {
  const { render } = await form({ version: "v1" });
  const id = "newimage0000000000001";
  shownMedia = { [`m/${id}/960.webp`]: `https://media.example/${id}-960.webp` };
  const content = { type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text: "Siehe unten." }] }, { type: "image", attrs: { mediaId: id, width: "100", align: "center", alt: "", w: 1000, h: 500 } }] };
  await render({ version: "v2", content });
  expect(document.querySelector(`img[src*="${id}"]`)).not.toBeNull();
});

test("text in a new read this editor can't read stays read-only, as on a first read", async () => {
  const { render } = await form({ version: "v1" });
  expect(document.querySelector('[role="textbox"][aria-label="What changed"]')!.getAttribute("contenteditable")).toBe("true");
  const content = { type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text: "Neu." }] }, { type: "futureBlock" }] };
  await render({ version: "v2", content: content as never });
  expect(document.querySelector('[role="textbox"][aria-label="What changed"]')!.getAttribute("contenteditable")).toBe("false");
});

test("a save's answer that comes after a newer read leaves the newer read's token", async () => {
  let answer = (_: unknown) => {};
  saveChangelogVersion.mockReturnValueOnce(new Promise((resolve) => (answer = resolve))).mockResolvedValue({ version: "v-next" });
  const { render } = await form({ version: "v1" });
  await submit();
  // A newer read lands first (a teammate's save, a translation): the form is mounted afresh with it.
  await render({ version: "v2", title: "Von jemand anderem" });
  // Typed in the newer form before the late answer comes: the answer, for a form no longer shown, touches neither.
  await act(async () => type(title(), "Von jemand anderem, ergänzt"));
  await act(async () => answer({ version: "v-late" }));
  // Another read with new text: the typing is carried on, from the newer read's token.
  await render({ version: "v3", title: "Noch neuer" });
  expect(title().value).toBe("Von jemand anderem, ergänzt");
  await submit();
  expect((saveChangelogVersion.mock.calls[1]![4] as FormData).get("version")).toBe("v2");
});

test("a save's answer that comes after the same text's newer read was taken keeps that read's token", async () => {
  let answer = (_: unknown) => {};
  saveChangelogVersion.mockReturnValueOnce(new Promise((resolve) => (answer = resolve))).mockResolvedValue({ version: "v-next" });
  const { render } = await form({ version: "v1" });
  // Saved as it is (to clear a mark, say), nothing typed; a newer read with the same text lands before its answer.
  await submit();
  await render({ version: "v2" });
  await act(async () => answer({ version: "v-late" }));
  await submit();
  expect((saveChangelogVersion.mock.calls[1]![4] as FormData).get("version")).toBe("v2");
});

test("an image uploaded into a draft that's carried across a new read still shows: its address goes with the draft", async () => {
  // Uploads set up (the page has a media map), the first read with no images.
  shownMedia = {};
  const { render } = await form({ version: "v1" });
  const id = "uploadedimage00000001";
  uploadImage.mockResolvedValueOnce({ mediaId: id, src: `https://media.example/${id}.png`, urls: { [`m/${id}/960.webp`]: `https://media.example/${id}-960.webp` }, w: 1000, h: 500 });
  const input = document.querySelector<HTMLInputElement>('input[type="file"][accept^="image"]')!;
  Object.defineProperty(input, "files", { value: [new File(["x"], "screen.png", { type: "image/png" })], configurable: true });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await vi.waitFor(() => expect(document.querySelector(`img[src*="${id}"]`)).not.toBeNull());
  // A new read with other text (a teammate's save): its media map has none of the upload's addresses.
  shownMedia = {};
  await render({ version: "v2", title: "Von jemand anderem" });
  expect(document.querySelector(`img[src*="${id}"]`)).not.toBeNull();
});

test("an image of the read a draft was made from still shows when a new read without it remounts the form", async () => {
  const id = "originalimage00000001";
  const withImage = { type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text: "Siehe unten." }] }, { type: "image", attrs: { mediaId: id, width: "100", align: "center", alt: "", w: 1000, h: 500 } }] };
  shownMedia = { [`m/${id}/960.webp`]: `https://media.example/${id}-960.webp` };
  const { render } = await form({ version: "v1", content: withImage });
  expect(document.querySelector(`img[src*="${id}"]`)).not.toBeNull();
  // The team edits the title; a new read (a teammate took the image out) has none of its address.
  await act(async () => type(title(), "Bearbeitet"));
  shownMedia = {};
  await render({ version: "v2", title: "Ohne Bild" });
  expect(title().value).toBe("Bearbeitet");
  expect(document.querySelector(`img[src*="${id}"]`)).not.toBeNull();
});

test("an article's version behind English: the orange line says in how many sections, with Show changes and Update those sections", async () => {
  const update = vi.fn().mockResolvedValue({});
  await form({ state: "behind", keepUpToDate: false }, { kind: "article", behind: { count: 2, changes: h("p", null, "Billing: Pay by card or invoice"), update } });
  expect(document.body.textContent).toContain("English changed in 2 sections since this was edited.");
  const button = (name: string) => [...document.querySelectorAll("button")].find((each) => each.textContent === name)!;
  await act(async () => button("Show changes").click());
  expect(document.body.textContent).toContain("What changed in English");
  expect(document.body.textContent).toContain("Billing: Pay by card or invoice");
  // It replaces the team's edits there: it asks first.
  await act(async () => button("Update those sections").click());
  expect(update).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Translate those sections again?");
  await act(async () => button("Translate again").click());
  expect(update).toHaveBeenCalledTimes(1);
  expect(toast.success).toHaveBeenCalledWith("Sections sent for translation");
});

test("Update those sections is off while a save's refresh is on its way: it sends the read the page shows, which the save just changed", async () => {
  const held = holdRefresh();
  saveChangelogVersion.mockImplementation(async () => {
    router.refresh();
    return { version: "v2" };
  });
  await form({ state: "behind", keepUpToDate: false }, { kind: "article", behind: { count: 1, changes: null, update: vi.fn() } });
  const update = () => [...document.querySelectorAll("button")].find((each) => each.textContent === "Update those sections")!;
  type(title(), "Bezahlt werden, jede Woche");
  await submit();
  // Saved ("Published" or "Saved" shows), the page not read again yet: what it sends would be refused as changed.
  expect(toast.success).toHaveBeenCalled();
  expect(update().getAttribute("aria-disabled")).toBe("true");
  await act(async () => held.refreshed());
  expect(update().getAttribute("aria-disabled")).toBe("false");
});

test("Update those sections is off while Keep up to date's refresh is on its way too: the switch changed the version", async () => {
  const held = holdRefresh();
  keepChangelogVersionUpToDate.mockResolvedValue({ version: "v2" });
  await form({ state: "behind", keepUpToDate: true }, { kind: "article", behind: { count: 1, changes: null, update: vi.fn() } });
  const update = () => [...document.querySelectorAll("button")].find((each) => each.textContent === "Update those sections")!;
  // Turned off: no question first (turning it on over the team's text asks).
  await act(async () => keep().click());
  expect(keepChangelogVersionUpToDate).toHaveBeenCalledTimes(1);
  expect(update().getAttribute("aria-disabled")).toBe("true");
  await act(async () => held.refreshed());
  expect(update().getAttribute("aria-disabled")).toBe("false");
});

test("Publish with sections of the draft behind English asks first: each ticked takes the new translation, sent with the version's form", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  await act(async () => root.render(h(ChangelogSavingContext, { value: { setPending } }, h(ArticleVersionSave, { behind: ["Billing\u001f0", "\u001f0"], defaultName: "English" }))));
  const publish = [...document.querySelectorAll("button")].find((each) => each.textContent === "Publish")!;
  expect(publish.type).toBe("button");
  await act(async () => publish.click());
  expect(document.body.textContent).toContain("English changed in 2 sections");
  const choices = [...document.querySelectorAll<HTMLInputElement>('input[name="take"]')];
  expect(choices.map((each) => [each.value, each.checked, each.getAttribute("form")])).toEqual([
    ["Billing\u001f0", true, "changelog-version"],
    ["\u001f0", true, "changelog-version"],
  ]);
  expect(document.body.textContent).toContain("Introduction");
  // The dialog's Publish submits the version's form.
  const send = [...document.querySelectorAll<HTMLButtonElement>("button")].filter((each) => each.textContent === "Publish").at(-1)!;
  expect([send.type, send.getAttribute("form"), send.value]).toEqual(["submit", "changelog-version", "publish"]);
});

test("an article's draft never published, with sections behind English, has the orange line too", async () => {
  await form({ state: "unwritten", keepUpToDate: false, own: true }, { kind: "article", behind: { count: 1, changes: null, update: vi.fn() } });
  expect(document.body.textContent).toContain("English changed in 1 section since this was edited.");
  expect(document.body.textContent).not.toContain("Not published yet");
});

test("Update those sections with typing not saved asks to save first; with no AI it isn't offered, and a version that can't translate says so", async () => {
  const update = vi.fn().mockResolvedValue({});
  await form({ state: "behind", keepUpToDate: false }, { kind: "article", behind: { count: 1, changes: null, update } });
  type(title(), "Bezahlt werden, jede Woche");
  await act(async () => [...document.querySelectorAll("button")].find((each) => each.textContent === "Update those sections")!.click());
  expect(toast.error).toHaveBeenCalledWith("Save your edits first.");
  expect(document.body.textContent).not.toContain("Translate those sections again?");
  expect(update).not.toHaveBeenCalled();
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  document.body.replaceChildren();
  await form({ state: "behind", keepUpToDate: false }, { kind: "article", behind: { count: 1, changes: null, update: null } });
  expect([...document.querySelectorAll("button")].some((each) => each.textContent === "Update those sections")).toBe(false);
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  document.body.replaceChildren();
  // Can't translate (waiting): the line says why, Show changes stays, and Update isn't offered though the page passed it.
  await form({ state: "waiting", keepUpToDate: true, waiting: "Out of credits" }, { kind: "article", behind: { count: 1, changes: h("p", null, "Billing"), update } });
  expect(document.body.textContent).toContain("Can't translate it yet: Out of credits.");
  const shown = [...document.querySelectorAll("button")].map((each) => each.textContent);
  expect(shown).toContain("Show changes");
  expect(shown).not.toContain("Update those sections");
});

test("Publish's question: a section English took out starts unticked and says ticking removes it; a long list scrolls inside the dialog", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  await act(async () => root.render(h(ChangelogSavingContext, { value: { setPending } }, h(ArticleVersionSave, { behind: ["Billing\u001f0", "Setup\u001f0"], gone: ["Setup\u001f0"], defaultName: "English" }))));
  await act(async () => [...document.querySelectorAll("button")].find((each) => each.textContent === "Publish")!.click());
  const choices = [...document.querySelectorAll<HTMLInputElement>('input[name="take"]')];
  expect(choices.map((each) => [each.value, each.checked])).toEqual([
    ["Billing\u001f0", true],
    ["Setup\u001f0", false],
  ]);
  expect(choices[1]!.closest("label")!.textContent).toBe("SetupTaken out of English: ticking removes it.");
  expect(choices[0]!.closest("label")!.textContent).toBe("Billing");
  expect(document.querySelector("fieldset")!.className).toContain("overflow-y-auto");
});

test("an article's version kept up to date says publishing English replaces the team's published edits, not a draft's", async () => {
  await form({ state: "current", keepUpToDate: true }, { kind: "article" });
  expect(document.body.textContent).toContain("Translated automatically from English. Publishing English again replaces your published edits in the sections it touches.");
});

test("turning an article's Keep up to date on over the team's text asks first: its published sections English changed in take a new translation", async () => {
  await form({ state: "written", keepUpToDate: false }, { kind: "article" });
  await act(async () => keep().click());
  expect(keepChangelogVersionUpToDate).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Translate it again?");
  expect(document.body.textContent).toContain("Published sections English changed in since your edits take a new translation.");
});

test("an article's published version with unpublished changes says readers get the published text until they're published", async () => {
  await form({ state: "written", keepUpToDate: false, own: true, draft: true }, { kind: "article" });
  expect(document.body.textContent).toContain("Unpublished changes: readers get the published text until you publish them.");
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  document.body.replaceChildren();
  // No draft: nothing to say.
  await form({ state: "written", keepUpToDate: false, own: true, draft: false }, { kind: "article" });
  expect(document.body.textContent).not.toContain("Unpublished changes");
});

test("Update those sections' confirm says sections English took out are removed, only when some are", async () => {
  const update = vi.fn().mockResolvedValue({});
  const ask = async (removes: boolean) => {
    await form({ state: "behind", keepUpToDate: false }, { kind: "article", behind: { count: 2, changes: null, update, removes } });
    await act(async () => [...document.querySelectorAll("button")].find((each) => each.textContent === "Update those sections")!.click());
    const text = document.querySelector('[role="alertdialog"]')!.textContent;
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    document.body.replaceChildren();
    return text;
  };
  expect(await ask(true)).toContain("Your edits in them are replaced. Sections English took out are removed.");
  const none = await ask(false);
  expect(none).toContain("Your edits in them are replaced.");
  expect(none).not.toContain("took out");
});
