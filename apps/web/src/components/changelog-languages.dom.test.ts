// @vitest-environment happy-dom
import { act, createContext, createElement as h, startTransition, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { TRPCClientError } from "@trpc/client";

type TranslationInput = { project: string; number: number; language: string; title?: string; content?: unknown; version: string; keepUpToDate?: boolean };
/** changelog.saveTranslation through /api/trpc: a Save (its title and text) or a Keep up to date (`keepUpToDate`), answered by each test. */
const saveTranslation = vi.fn<(input: TranslationInput) => Promise<{ version: string }>>();
/** Refused as the router refuses: its message, and the operation's code ("changed": changed meanwhile). */
const refused = (message: string, code = "refused") => Object.assign(new TRPCClientError(message), { shape: { message }, data: { code } });
const sent = () => saveTranslation.mock.calls.map(([input]) => input);
/** What the n-th Save sent (from the end, if negative). */
const saved = (n: number) => sent().filter((input) => input.keepUpToDate === undefined).at(n)!;
/** The Keep up to date switches sent. */
const kept = () => sent().filter((input) => input.keepUpToDate !== undefined);
/** A Keep up to date's call, as the hook sends it. */
const keepCall = (keepUpToDate: boolean, version: string) => ({ project: "acme", number: 1, language: "de", keepUpToDate, version });
/** Saves and Keep up to dates answered apart. */
const answerEach = (save: (input: TranslationInput) => Promise<{ version: string }>, keep: (input: TranslationInput) => Promise<{ version: string }>) =>
  saveTranslation.mockImplementation((input) => (input.keepUpToDate === undefined ? save(input) : keep(input)));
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
  saveTranslation.mockReset();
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

const title = () => document.querySelector<HTMLInputElement>('[name="title"]')!;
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
  // The publish answers when the test says; the hook then refreshes the page (held here).
  let answer = () => {};
  saveTranslation.mockImplementation(() => new Promise((resolve) => (answer = () => resolve({ version: "v2" }))));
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
  saveTranslation.mockImplementation(async (input) => {
    if (input.version !== "v2") throw refused("It changed since you opened it", "changed");
    return { version: "v3" };
  });
  await rerender({ version: "v2", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Neu übersetzt." }] }] } });
  expect(title().value).toBe("Dunkler Modus für alle, getippt");
  for (const name of ["intent", "take"]) document.querySelector(`input[name="${name}"]`)?.remove();
  await submit();
  expect(saved(-1).version).toBe("v1");
  expect(document.body.textContent).toContain("It changed since you opened it");
});

test("a plain Save goes on from the saved version at once: typed before its refresh lands, the next Save goes through", async () => {
  const held = holdRefresh();
  saveTranslation.mockResolvedValue({ version: "v2" });
  await form();
  type(title(), "Dunkler Modus für alle");
  await submit();
  // Answered, its refresh still on its way: typed again, and saved again from the saved version.
  expect(token()).toBe("v2");
  type(title(), "Dunkler Modus für alle, jetzt");
  await submit();
  expect(saved(1).version).toBe("v2");
  // (Its refreshes let go: a pending transition would hold up the next test's.)
  await act(async () => held.refreshed());
});

test("an article's version's title grows with its lines by its scroll height where the browser lacks field-sizing (Firefox)", async () => {
  vi.stubGlobal("CSS", { supports: () => false });
  const tall = vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockReturnValue(72);
  // Typed as a browser does (past React's value tracker, so its onChange runs).
  const typeTitle = (value: string) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(title(), value);
    title().dispatchEvent(new Event("input", { bubbles: true }));
  };
  try {
    await form({}, { kind: "article" });
    expect(title().style.height).toBe("72px");
    tall.mockReturnValue(108);
    typeTitle("Dunkler Modus für alle, auch auf schmalen Bildschirmen");
    expect(title().style.height).toBe("108px");
    // Pasted lines are joined first, then measured: the joined line's height, not the pasted one's.
    tall.mockImplementation(function (this: HTMLTextAreaElement) {
      return /\n/.test(this.value) ? 144 : 36;
    });
    typeTitle("Dunkler Modus\nfür alle");
    expect(title().value).toBe("Dunkler Modus für alle");
    expect(title().style.height).toBe("36px");
  } finally {
    tall.mockRestore();
    vi.unstubAllGlobals();
  }
});

test("an article's version keeps its place in the text when a save's new read mounts its form afresh: the scroller is the editor's, not the form's", async () => {
  saveTranslation.mockResolvedValue({ version: "v2" });
  const { render } = await form({}, { kind: "article" });
  const scroller = document.querySelector<HTMLElement>(".docs-editor-scroll")!;
  scroller.scrollTop = 240;
  type(title(), "Dunkler Modus für alle");
  await submit();
  // The page read again with the saved text: a new form (versionTextKey), in the same scroller, where it was.
  const before = document.querySelector("form");
  await render({ version: "v2", title: "Dunkler Modus für alle" });
  expect(document.querySelector("form")).not.toBe(before);
  expect(document.querySelector(".docs-editor-scroll")).toBe(scroller);
  expect(scroller.scrollTop).toBe(240);
  // Its line is in the row still, from the new form.
  expect(document.querySelector('[role="group"][aria-label="Language"]')!.textContent).toContain("Translated from English·Keep up to date");
});

test("a failed save keeps what was typed and says why; the top bar's Save shows it's saving meanwhile", async () => {
  let fail = (_: unknown) => {};
  saveTranslation.mockReturnValue(new Promise((_, reject) => (fail = reject)));
  await form();
  type(title(), "Dunkler Modus für alle");
  await submit();
  expect(setPending).toHaveBeenLastCalledWith(true);
  // The version read goes with it.
  expect(saved(0).version).toBe("v1");
  await act(async () => fail(refused("It or the entry changed since you opened it", "changed")));
  expect(setPending).toHaveBeenLastCalledWith(false);
  expect(title().value).toBe("Dunkler Modus für alle");
  expect(document.body.textContent).toContain("It or the entry changed since you opened it");
  // Refused, nothing changed: the page isn't read again.
  expect(router.refresh).not.toHaveBeenCalled();
});

test("a save and a Keep up to date that land read the page again, as their server actions did", async () => {
  answerEach(async () => ({ version: "v2" }), async () => ({ version: "v3" }));
  await form();
  type(title(), "Dunkler Modus für alle");
  await submit();
  expect(router.refresh).toHaveBeenCalledTimes(1);
  await act(async () => keep().click());
  expect(kept()).toHaveLength(1);
  expect(router.refresh).toHaveBeenCalledTimes(2);
});

test("a Keep up to date asked for while a save is on its way waits for it: one at a time, in the order asked", async () => {
  let answer = (_: { version: string }) => {};
  // The save before it changed the text: from the token it was asked from, the Keep is refused as changed meanwhile.
  answerEach(() => new Promise((resolve) => (answer = resolve)), async () => {
    throw refused("It or the entry changed since you opened it", "changed");
  });
  await form();
  type(title(), "Dunkler Modus für alle");
  await submit();
  await act(async () => keep().click());
  // Not sent while the save is on its way: it could land first, and the save's answer would undo it.
  expect(saveTranslation).toHaveBeenCalledTimes(1);
  expect(kept()).toHaveLength(0);
  await act(async () => answer({ version: "v2" }));
  expect(saveTranslation).toHaveBeenCalledTimes(2);
  // From the token it was asked from, never one the save answered: what Keep up to date's confirmation accounted for. The
  // text changed since, so it's refused and says so, the switch put back (never a translation over the text just written).
  expect(saveTranslation).toHaveBeenCalledWith(keepCall(false, "v1"));
  expect(keep().checked).toBe(true);
  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("It changed meanwhile"));
});

test("Keep up to date follows what's saved, and unsaved edits stay as it changes", async () => {
  saveTranslation.mockResolvedValue({ version: "v-kept" });
  const { render } = await form();
  expect(keep().checked).toBe(true);
  type(title(), "Noch nicht gespeichert");
  keep().focus();
  await act(async () => keep().click());
  expect(saveTranslation).toHaveBeenCalledWith(keepCall(false, "v1"));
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

test.each([
  { text: "the team's own text", state: "written" as const },
  { text: "a draft saved and not published (the team's text too)", state: "unwritten" as const },
])("turning Keep up to date on over $text asks first", async ({ state }) => {
  saveTranslation.mockResolvedValue({ version: "v-kept" });
  await form({ state, keepUpToDate: false, own: true });
  await act(async () => keep().click());
  expect(saveTranslation).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Translate it again?");
  const button = [...document.querySelectorAll("button")].find((each) => each.textContent === "Translate again")!;
  await act(async () => button.click());
  expect(saveTranslation).toHaveBeenCalledWith(keepCall(true, "v1"));
});

test("a save that leaves the text as it was is what the next save goes from; the switch ignores changes while it saves, keeping focus", async () => {
  saveTranslation.mockResolvedValueOnce({ version: "v2" }).mockResolvedValueOnce({ version: "v3" });
  await form({ state: "setting", keepUpToDate: false });
  // Saved unchanged (to clear the product setting's mark), then again: the second goes with the first's new token.
  await submit();
  await submit();
  expect(saved(1).version).toBe("v2");
  let answer = (_: { version: string }) => {};
  saveTranslation.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await form({ code: "de", keepUpToDate: true });
  const second = document.querySelectorAll<HTMLInputElement>('[role="switch"]')[1]!;
  second.focus();
  await act(async () => second.click());
  expect(second.disabled).toBe(false);
  expect(second.getAttribute("aria-disabled")).toBe("true");
  await act(async () => second.click());
  expect(kept()).toHaveLength(1);
  await act(async () => answer({ version: "v4" }));
  expect(document.activeElement).toBe(second);
});

test("the switch goes from the page's latest read, not the token the text was loaded with; refused as changed, it says so and goes back", async () => {
  saveTranslation.mockRejectedValueOnce(refused("changed", "changed")).mockResolvedValueOnce({ version: "v-on" });
  // No text of the team's (`own` false): turning it on doesn't ask first, so the toggle goes straight to the server.
  const { render } = await form({ keepUpToDate: false, state: "current", own: false });
  // The English edited since, the page read again: a new token, the same text.
  await render({ keepUpToDate: false, state: "translating", version: "v2", own: false });
  await act(async () => keep().click());
  expect(saveTranslation).toHaveBeenLastCalledWith(keepCall(true, "v2"));
  // Nothing typed (the switch's own click isn't an edit): the page is read again.
  expect(router.refresh).toHaveBeenCalledTimes(1);
  expect(toast.error).toHaveBeenCalledWith("It changed meanwhile: shown as it is now. Try again.");
  expect(keep().checked).toBe(false);
  // The page read again (the action refreshed it): the next try goes from that read.
  await render({ keepUpToDate: false, state: "translating", version: "v3", own: false });
  await act(async () => keep().click());
  expect(saveTranslation).toHaveBeenLastCalledWith(keepCall(true, "v3"));
  expect(keep().checked).toBe(true);
  // Nothing typed: Save goes from the newest read, here the one its own toggle got back.
  expect(document.querySelector<HTMLInputElement>('input[name="version"]')!.value).toBe("v-on");
});

test("Keep up to date goes on from the new version at once: typed before its refresh lands, the next Save goes through", async () => {
  const held = holdRefresh();
  answerEach(async () => ({ version: "v3" }), async () => ({ version: "v2" }));
  await form();
  await act(async () => keep().click());
  // Answered, its refresh still on its way: typed, and saved from the switch's version.
  type(title(), "Dunkler Modus für alle");
  await submit();
  expect(saved(0).version).toBe("v2");
  await act(async () => held.refreshed());
});

test("a first toggle (no version yet) gives Save the new version's token, so the next save isn't refused", async () => {
  answerEach(async () => ({ version: "v-saved" }), async () => ({ version: "v-made" }));
  await form({ state: "unwritten", keepUpToDate: false, version: "v-none", own: false });
  await act(async () => keep().click());
  expect(saveTranslation).toHaveBeenCalledWith(keepCall(true, "v-none"));
  await submit();
  expect(saved(0).version).toBe("v-made");
});

test("a toggle's token is taken for Save only where the form's text goes from the read it acted on; edits from an older read keep its token", async () => {
  answerEach(async () => ({ version: "v-saved" }), async () => ({ version: "v-after" }));
  const { render } = await form({ keepUpToDate: true, version: "v1" });
  await act(async () => type(title(), "Bearbeitet"));
  // The English edited meanwhile: the page's new read, the form's text still from v1.
  await render({ keepUpToDate: true, version: "v2" });
  await act(async () => keep().click());
  expect(saveTranslation).toHaveBeenCalledWith(keepCall(false, "v2"));
  await submit();
  // Still v1's: the server refuses an edit made before the English changed.
  expect(saved(0).version).toBe("v1");
});

test("a toggle refused as changed with edits typed keeps them: the page isn't read again over them", async () => {
  saveTranslation.mockRejectedValue(refused("changed", "changed"));
  await form({ keepUpToDate: true });
  await act(async () => type(title(), "Korrigiert, nicht gespeichert"));
  await act(async () => keep().click());
  expect(router.refresh).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith("It changed meanwhile. Copy your edits, then reload.");
  expect(title().value).toBe("Korrigiert, nicht gespeichert");
  expect(keep().checked).toBe(true);
});

test("the version's language is on its title and text only, the default language's while it's still that text; the line and errors stay the app's", async () => {
  saveTranslation.mockRejectedValue(refused("It or the entry changed since you opened it", "changed"));
  await form();
  const text = () => document.querySelector('[role="textbox"][aria-label="What changed"]')!;
  expect(title().lang).toBe("de");
  expect(text().getAttribute("lang")).toBe("de");
  await submit();
  const error = [...document.querySelectorAll("p, div")].find((each) => each.textContent === "It or the entry changed since you opened it")!;
  expect(error.closest("[lang]")).toBeNull();
  expect(document.querySelectorAll("[lang]")).toHaveLength(2);
  // Not written yet, or its first translation on its way (or failing): the default language's text, and its lang.
  for (const shown of [{ state: "unwritten", keepUpToDate: false }, { state: "waiting", keepUpToDate: true, title: "Dark mode" }] as const) {
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    document.body.replaceChildren();
    await form({ ...shown, own: false });
    expect(title().lang).toBe("en");
    expect(text().getAttribute("lang")).toBe("en");
  }
});

test("an edit in the text that fires no input event (Enter, paste, drop) counts as typed: a refused toggle doesn't read the page again over it", async () => {
  saveTranslation.mockRejectedValue(refused("changed", "changed"));
  await form({ keepUpToDate: true });
  const editor = (document.querySelector('[role="textbox"][aria-label="What changed"]') as HTMLElement & { editor: { commands: { insertContent: (text: string) => void } } }).editor;
  await act(async () => editor.commands.insertContent(" Neu."));
  await act(async () => keep().click());
  expect(router.refresh).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith("It changed meanwhile. Copy your edits, then reload.");
});

test("text typed while the toggle's request is on its way counts: its refusal doesn't read the page again over it", async () => {
  let fail = (_: unknown) => {};
  saveTranslation.mockReturnValue(new Promise((_, reject) => (fail = reject)));
  await form({ keepUpToDate: true });
  await act(async () => keep().click());
  await act(async () => type(title(), "Während der Anfrage getippt"));
  await act(async () => fail(refused("changed", "changed")));
  expect(router.refresh).not.toHaveBeenCalled();
  expect(title().value).toBe("Während der Anfrage getippt");
});

test("a form with nothing typed goes from the page's new read; one with edits keeps the token they were made from", async () => {
  saveTranslation.mockResolvedValue({ version: "v-saved" });
  const { render } = await form({ version: "v1" });
  // The page read again (the English edited, say), the text the same: nothing typed, so Save goes from it.
  await render({ version: "v2" });
  await submit();
  expect(saved(0).version).toBe("v2");
  // Edited, then read again: the edit keeps the token it was made from, so the server refuses it.
  await act(async () => type(title(), "Bearbeitet"));
  await render({ version: "v3" });
  await submit();
  expect(saved(1).version).toBe("v-saved");
});

test("text typed while a save is on its way stays unsaved: a later read's token isn't taken for it", async () => {
  let answer = (_: { version: string }) => {};
  saveTranslation.mockReturnValueOnce(new Promise((resolve) => (answer = resolve))).mockResolvedValue({ version: "v-later" });
  const { render } = await form({ version: "v1" });
  await act(async () => type(title(), "Erste Fassung"));
  await submit();
  // Typed while the save is on its way.
  await act(async () => type(title(), "Zweite Fassung"));
  await act(async () => answer({ version: "v-saved" }));
  // The page reads again (the English edited, say): the form still has an unsaved edit, so it keeps its own save's token.
  await render({ version: "v-new" });
  await submit();
  expect(saved(1).version).toBe("v-saved");
});

test("typing while a save is on its way survives the page's next read, which shows what the save stored: the form isn't remounted", async () => {
  let answer = (_: { version: string }) => {};
  saveTranslation.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  const { render } = await form({ version: "v1" });
  await act(async () => type(title(), "Gespeicherter Titel"));
  await submit();
  await act(async () => type(title(), "Gespeicherter Titel, weiter getippt"));
  await act(async () => answer({ version: "v-saved" }));
  // The page reads again after the save: the title and text it stored.
  await render({ version: "v-saved", title: "Gespeicherter Titel" });
  expect(title().value).toBe("Gespeicherter Titel, weiter getippt");
  // The carried draft goes from the save's token (its own save, not someone else's change): the next Save isn't refused.
  saveTranslation.mockResolvedValueOnce({ version: "v-next" });
  await submit();
  expect(saved(-1).version).toBe("v-saved");
});

test("with nothing typed, a new read's title and text are set in place, and its token taken with them", async () => {
  saveTranslation.mockResolvedValue({ version: "v-saved" });
  const { render } = await form({ version: "v1" });
  const editorText = () => document.querySelector('[role="textbox"][aria-label="What changed"]')!.textContent;
  // A teammate's save (or a translation) lands: its text comes with the new read.
  const newer = { type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text: "Neue Fassung." }] }] };
  await render({ version: "v2", title: "Neuer Titel", content: newer });
  expect(title().value).toBe("Neuer Titel");
  expect(editorText()).toContain("Neue Fassung.");
  // Set in place, not typed: Save goes from that read.
  await submit();
  expect(saved(0).version).toBe("v2");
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
  let answer = (_: { version: string }) => {};
  saveTranslation.mockReturnValueOnce(new Promise((resolve) => (answer = resolve))).mockResolvedValue({ version: "v-next" });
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
  expect(saved(1).version).toBe("v2");
});

test("a save's answer that comes after the same text's newer read was taken keeps that read's token", async () => {
  let answer = (_: { version: string }) => {};
  saveTranslation.mockReturnValueOnce(new Promise((resolve) => (answer = resolve))).mockResolvedValue({ version: "v-next" });
  const { render } = await form({ version: "v1" });
  // Saved as it is (to clear a mark, say), nothing typed; a newer read with the same text lands before its answer.
  await submit();
  await render({ version: "v2" });
  await act(async () => answer({ version: "v-late" }));
  await submit();
  expect(saved(1).version).toBe("v2");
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

test("an article's version behind English: its language row says in how many sections, with Update from English", async () => {
  const update = vi.fn().mockResolvedValue({});
  await form({ state: "behind", keepUpToDate: false }, { kind: "article", behind: { count: 2, update } });
  const row = document.querySelector('[role="group"][aria-label="Language"]')!;
  expect(row.textContent).toContain("Edited by hand·Keep up to date·English changed in 2 sections");
  const button = (name: string) => [...document.querySelectorAll("button")].find((each) => each.textContent === name)!;
  // It replaces the team's edits there: it asks first.
  await act(async () => button("Update from English").click());
  expect(update).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Translate those sections again?");
  await act(async () => button("Translate again").click());
  expect(update).toHaveBeenCalledTimes(1);
  expect(toast.success).toHaveBeenCalledWith("Sections sent for translation");
});

test("Update from English is off while a save's refresh is on its way: it sends the read the page shows, which the save just changed", async () => {
  const held = holdRefresh();
  saveTranslation.mockResolvedValue({ version: "v2" });
  await form({ state: "behind", keepUpToDate: false }, { kind: "article", behind: { count: 1, update: vi.fn() } });
  const update = () => [...document.querySelectorAll("button")].find((each) => each.textContent === "Update from English")!;
  type(title(), "Bezahlt werden, jede Woche");
  await submit();
  // Saved ("Published" or "Saved" shows), the page not read again yet: what it sends would be refused as changed.
  expect(toast.success).toHaveBeenCalled();
  expect(update().getAttribute("aria-disabled")).toBe("true");
  await act(async () => held.refreshed());
  expect(update().getAttribute("aria-disabled")).toBe("false");
});

test("Update from English is off while Keep up to date's refresh is on its way too: the switch changed the version", async () => {
  const held = holdRefresh();
  saveTranslation.mockResolvedValue({ version: "v2" });
  await form({ state: "behind", keepUpToDate: true }, { kind: "article", behind: { count: 1, update: vi.fn() } });
  const update = () => [...document.querySelectorAll("button")].find((each) => each.textContent === "Update from English")!;
  // Turned off: no question first (turning it on over the team's text asks).
  await act(async () => keep().click());
  expect(kept()).toHaveLength(1);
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

test("an article's draft never published, with sections behind English, says both in its language row", async () => {
  await form({ state: "unwritten", keepUpToDate: false, own: true }, { kind: "article", behind: { count: 1, update: vi.fn() } });
  expect(document.querySelector('[role="group"][aria-label="Language"]')!.textContent).toContain("Not published yet·Keep up to date·English changed in 1 section");
});

test("Update from English with typing not saved asks to save first; with no AI it isn't offered, and a version that can't translate says so", async () => {
  const update = vi.fn().mockResolvedValue({});
  await form({ state: "behind", keepUpToDate: false }, { kind: "article", behind: { count: 1, update } });
  type(title(), "Bezahlt werden, jede Woche");
  await act(async () => [...document.querySelectorAll("button")].find((each) => each.textContent === "Update from English")!.click());
  expect(toast.error).toHaveBeenCalledWith("Save your edits first.");
  expect(document.body.textContent).not.toContain("Translate those sections again?");
  expect(update).not.toHaveBeenCalled();
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  document.body.replaceChildren();
  await form({ state: "behind", keepUpToDate: false }, { kind: "article", behind: { count: 1, update: null } });
  expect([...document.querySelectorAll("button")].some((each) => each.textContent === "Update from English")).toBe(false);
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  document.body.replaceChildren();
  // Can't translate (waiting): the row says why, and Update isn't offered though the page passed it.
  await form({ state: "waiting", keepUpToDate: true, waiting: "Out of credits" }, { kind: "article", behind: { count: 1, update } });
  expect(document.body.textContent).toContain("Can't translate yet: Out of credits");
  expect([...document.querySelectorAll("button")].map((each) => each.textContent)).not.toContain("Update from English");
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

test("an article's version's language row: where it stands in one short line, then Keep up to date, whatever its state", async () => {
  const rowLine = async (changes: Partial<typeof view>) => {
    await form(changes, { kind: "article" });
    const row = document.querySelector('[role="group"][aria-label="Language"]')!;
    const text = row.textContent;
    // The switch is in the row, named by its words.
    expect(row.querySelector('[role="switch"]')!.closest("label")!.textContent).toBe("Keep up to date");
    await act(async () => roots.splice(0).forEach((root) => root.unmount()));
    document.body.replaceChildren();
    return text!.replace(/^Deutsch/, "");
  };
  expect(await rowLine({ state: "current", keepUpToDate: true })).toBe("Translated from English·Keep up to date");
  // Kept up to date: the line opens in full (a button: a tap or the keyboard too), with what publishing English does to
  // the team's published edits.
  await form({ state: "current", keepUpToDate: true }, { kind: "article" });
  const line = [...document.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Language"] button')].find((each) => each.textContent === "Translated from English")!;
  expect(line.type).toBe("button");
  await act(async () => line.click());
  expect(document.body.textContent).toContain("Translated from English. Publishing English again replaces your published edits in the sections it touches.");
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  document.body.replaceChildren();
  expect(await rowLine({ state: "translating", keepUpToDate: true })).toBe("Translating from English…·Keep up to date");
  expect(await rowLine({ state: "written", keepUpToDate: false })).toBe("Edited by hand·Keep up to date");
  expect(await rowLine({ state: "unwritten", keepUpToDate: false, own: false })).toBe("Not written yet: starts as English·Keep up to date");
  // No side panel or banner beside the text.
  await form({ state: "current", keepUpToDate: true }, { kind: "article" });
  expect(document.querySelector("aside")).toBeNull();
});

test("turning an article's Keep up to date on over the team's text asks first: its published sections English changed in take a new translation", async () => {
  await form({ state: "written", keepUpToDate: false }, { kind: "article" });
  await act(async () => keep().click());
  expect(saveTranslation).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Translate it again?");
  expect(document.body.textContent).toContain("Published sections English changed in since your edits take a new translation.");
});

test("Update from English's confirm says sections English took out are removed, only when some are", async () => {
  const update = vi.fn().mockResolvedValue({});
  const ask = async (removes: boolean) => {
    await form({ state: "behind", keepUpToDate: false }, { kind: "article", behind: { count: 2, update, removes } });
    await act(async () => [...document.querySelectorAll("button")].find((each) => each.textContent === "Update from English")!.click());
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
