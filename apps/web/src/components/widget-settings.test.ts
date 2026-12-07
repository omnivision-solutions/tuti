// @vitest-environment happy-dom
import { act, createElement as h, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { WidgetIcon } from "@/lib/widget-icons";

const refreshes = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: refreshes }) }));
const saves = vi.hoisted(() => vi.fn());
vi.mock("@/components/trpc", () => ({ useTRPCClient: () => ({ widget: { update: { mutate: saves } } }), errorMessage: () => "Couldn't save that. Try again." }));

const { WidgetSettings } = await import("./widget-settings");
const { usePreviewPage } = await import("./customize-shell");

/** The page's pane (PortalSettingsPane's provider): its `reload` is the page's refresh. */
function Pane({ children }: { children: ReactNode }) {
  return usePreviewPage("Widget").provider(children);
}

/** The project's `updatedAt` at second `n` of a made-up day: 0 as the page loads, each write the next (`writes`). */
const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
let writes = 0;
type Part = "docs" | "messages" | "feedback" | "whatsNew";
/** widget.update as the server answers: the parts hidden as `hidden`, Messages' tab as `messages` has it where it's sent. */
async function stored(input: { hidden?: Part[]; messages?: boolean }) {
  const others = (input.hidden ?? []).filter((part) => part !== "messages");
  const tabHidden = input.messages === undefined ? (input.hidden ?? []).includes("messages") : !input.messages;
  return { hidden: tabHidden ? [...others, "messages"] : others, updatedAt: at(++writes) };
}

beforeEach(() => {
  writes = 0;
  saves.mockReset().mockImplementation(stored);
  refreshes.mockReset();
});
afterEach(() => document.body.replaceChildren());

/**
 * The settings as the page has them, with `icon` stored (and `iconImage`, the team's upload; `tabs`, Messages and the parts
 * hidden); rendered again with each refresh's icon (and its tabs).
 */
async function page(icon: WidgetIcon, iconImage: { id: string; url: string } | null = null, tabs: { messages: boolean; hidden: Part[]; updatedAt?: string } = { messages: true, hidden: [] }) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const refresh = (stored: WidgetIcon, storedTabs = tabs) =>
    act(async () =>
      root.render(
        h(
          Pane,
          null,
          h(WidgetSettings, {
          projectSlug: "acme",
          label: "Help",
          color: "#0f766e",
          defaultColor: "#0f766e",
          colorFollows: true,
          position: "bottom-right",
          links: [],
          icon: stored,
          iconImage,
          upgrade: null,
          title: "",
          greeting: "",
          updatedAt: at(0),
          ...storedTabs,
          onPortal: false,
        }),
        ),
      ),
    );
  await refresh(icon);
  const radio = (value: WidgetIcon) => box.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)!;
  return {
    refresh,
    pick: (value: WidgetIcon) => act(async () => radio(value).click()),
    remove: () => act(async () => box.querySelector<HTMLButtonElement>('button[aria-label="Remove your icon"]')!.click()),
    // "Save changes" submits the form. As an event: happy-dom's requestSubmit finds the colour's "#0f766e" a pattern
    // mismatch, and gives a submitter FormData refuses.
    save: () => act(async () => void box.querySelector("form")!.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }))),
    picked: () => box.querySelector<HTMLInputElement>('input[name="icon"]:checked')?.value,
  };
}

test("the form as widget.update gets it: a colour following the accent as null, switches off as false, the announcement popup (Changelog's) left out, Home's parts switched off hidden (Messages as its own switch), blank link rows left out", async () => {
  const { save } = await page("help");
  await act(async () => document.querySelector<HTMLInputElement>("#widget-show-messages")!.click());
  // Two rows added, one filled in: the blank one isn't sent (it would be refused for want of a label).
  const addLink = () => act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Add link"]')!.click());
  await addLink();
  await addLink();
  document.querySelector<HTMLInputElement>('input[name="linkLabel"]')!.value = "Status";
  document.querySelector<HTMLInputElement>('input[name="linkUrl"]')!.value = "https://status.example.com";
  await save();
  expect(saves).toHaveBeenCalledExactlyOnceWith({
    project: "acme",
    label: "Help",
    color: null,
    position: "bottom-right",
    links: [{ label: "Status", url: "https://status.example.com" }],
    onPortal: false,
    icon: "help",
    iconImage: null,
    title: "",
    greeting: "",
    hidden: [],
    // Switched off: chat's one switch (ST14).
    messages: false,
  });
});

test("Messages is sent only where its switch differs from what the form last loaded or saved: a save changes neither of its halves by itself", async () => {
  // Its inbox on, its tab hidden: Messages reads off, and a save keeps both as they are.
  const { save, refresh } = await page("chat", null, { messages: false, hidden: ["messages"] });
  const messages = () => document.querySelector<HTMLInputElement>("#widget-show-messages")!;
  expect(messages().checked).toBe(false);
  await save();
  expect(saves.mock.calls[0]![0]).not.toHaveProperty("messages");
  expect(saves.mock.calls[0]![0]).toMatchObject({ hidden: ["messages"] });
  // Flipped on and saved, then off and saved again before the page's refresh: each is sent.
  await act(async () => messages().click());
  await save();
  expect(saves.mock.calls[1]![0]).toMatchObject({ messages: true });
  await act(async () => messages().click());
  await save();
  expect(saves.mock.calls[2]![0]).toMatchObject({ messages: false });
  // A teammate turned it on meanwhile (the refresh brings it; this switch, as left, still shows off): a save without
  // flipping it again leaves it on.
  await refresh("chat", { messages: true, hidden: [], updatedAt: at(++writes) });
  await save();
  expect(saves.mock.calls[3]![0]).not.toHaveProperty("messages");
  expect(saves.mock.calls[3]![0]).toMatchObject({ hidden: [] });
});

test("a save before the last one's refresh keeps Messages' tab as that save left it, not as the page loaded it", async () => {
  const messages = () => document.querySelector<HTMLInputElement>("#widget-show-messages")!;
  // Turned on with its tab hidden, then saved again: the tab stays shown (chat stays on).
  const { save, refresh } = await page("chat", null, { messages: false, hidden: ["messages"] });
  await act(async () => messages().click());
  await save();
  await save();
  expect(saves.mock.calls[1]![0]).not.toHaveProperty("messages");
  expect(saves.mock.calls[1]![0]).toMatchObject({ hidden: [] });
  // Of the two saves' refreshes only one shows (Next renders the latest), and a teammate had turned it off again before it
  // was read: the next save keeps theirs.
  await refresh("chat", { messages: false, hidden: ["messages"], updatedAt: at(++writes) });
  await save();
  expect(saves.mock.calls[2]![0]).toMatchObject({ hidden: ["messages"] });
  document.body.replaceChildren();

  // Off, then saved again: the tab stays hidden (chat stays off). Also with a refresh read before it (the tab shown)
  // landing while the first save was on its way.
  saves.mockClear();
  const off = await page("chat", null, { messages: true, hidden: [] });
  await act(async () => messages().click());
  let saved!: () => void;
  saves.mockImplementationOnce((input) => new Promise((resolve) => (saved = () => resolve(stored(input)))));
  const first = off.save();
  await off.refresh("chat", { messages: true, hidden: [], updatedAt: at(0) });
  saved();
  await first;
  await off.save();
  expect(saves.mock.calls[1]![0]).not.toHaveProperty("messages");
  expect(saves.mock.calls[1]![0]).toMatchObject({ hidden: ["messages"] });
  document.body.replaceChildren();

  // Off and saved, on and saved, then the first save's refresh (the tab hidden) lands before the second's: a save then
  // keeps the tab as the second left it.
  saves.mockClear();
  const twice = await page("chat", null, { messages: true, hidden: [] });
  await act(async () => messages().click());
  await twice.save();
  const afterFirst = at(writes);
  await act(async () => messages().click());
  await twice.save();
  expect(saves.mock.calls[1]![0]).toMatchObject({ messages: true });
  await twice.refresh("chat", { messages: false, hidden: ["messages"], updatedAt: afterFirst });
  await twice.save();
  expect(saves.mock.calls[2]![0]).not.toHaveProperty("messages");
  expect(saves.mock.calls[2]![0]).toMatchObject({ hidden: [] });
});

test("Messages flipped on and back off, then turned on by a teammate, isn't turned off by the next save", async () => {
  const { save, refresh } = await page("chat", null, { messages: false, hidden: [] });
  const messages = () => document.querySelector<HTMLInputElement>("#widget-show-messages")!;
  await act(async () => messages().click());
  await act(async () => messages().click());
  await refresh("chat", { messages: true, hidden: [] });
  await save();
  expect(saves.mock.calls[0]![0]).not.toHaveProperty("messages");
});

test("a Messages flip whose save failed is sent with the next one", async () => {
  saves.mockRejectedValueOnce(new Error("refused"));
  const { save } = await page("chat", null, { messages: false, hidden: [] });
  await act(async () => document.querySelector<HTMLInputElement>("#widget-show-messages")!.click());
  await save();
  await save();
  expect(saves.mock.calls[1]![0]).toMatchObject({ messages: true });
});

test("a save's own refresh, landing after a pick made since, keeps that pick", async () => {
  const { refresh, pick, save, picked } = await page("chat");
  await pick("help");
  await save();
  expect(saves).toHaveBeenCalledOnce();
  // The save refreshes the page (the pane's reload), before it's done: what's stored comes back as the props.
  expect(refreshes).toHaveBeenCalledOnce();
  await pick("megaphone");
  await refresh("help");
  expect(picked()).toBe("megaphone");
});

test("the uploaded icon, saved and removed before the save's own refresh, stays removed", async () => {
  const { refresh, pick, remove, save, picked } = await page("chat", { id: "m1", url: "https://tuti.example/i.png" });
  await pick("image");
  await save();
  expect(saves).toHaveBeenCalledOnce();
  // Remove picks the chat bubble again: a pick since the save.
  await remove();
  expect(picked()).toBe("chat");
  await refresh("image");
  expect(picked()).toBe("chat");
});

test("after a save that failed, a refresh with the icon it sent is a teammate's, and is followed", async () => {
  saves.mockRejectedValue(new Error("refused"));
  const { refresh, pick, save, picked } = await page("chat");
  await pick("help");
  await save();
  expect(saves).toHaveBeenCalledOnce();
  // Refused: nothing changed, so no refresh.
  expect(refreshes).not.toHaveBeenCalled();
  await pick("megaphone");
  await refresh("help");
  expect(picked()).toBe("help");
});
