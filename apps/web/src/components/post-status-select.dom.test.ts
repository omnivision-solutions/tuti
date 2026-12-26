// @vitest-environment happy-dom
import type { PostStatus } from "@tuti/db";
import { act, createElement as h, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// Each status save answers when the test says so.
const answers: (() => void)[] = [];
const mutate = vi.fn(() => new Promise<object>((resolve) => answers.push(() => resolve({}))));
// One client for the page, as the provider's.
// Who each move emails (posts.moveEmails), answered or refused when the test says so.
const counts: { resolve: (posts: { number: number; status: PostStatus; emails: Partial<Record<PostStatus, number>> }[]) => void; reject: (error: Error) => void }[] = [];
const query = vi.fn(() => new Promise<object>((resolve, reject) => counts.push({ resolve: (posts) => resolve({ posts }), reject })));
const client = { posts: { update: { mutate }, moveEmails: { query } } };
const refresh = vi.fn();
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const { PostStatusMenu, useSavePostStatus } = await import("./post-status-select");
const { InOrderProvider } = await import("./trpc");

beforeEach(() => {
  vi.clearAllMocks();
  answers.length = 0;
  counts.length = 0;
});
afterEach(() => document.body.replaceChildren());

/** A card's way to change its status: the roadmap's drag and each card's menu are such components, side by side. */
const saves: Record<string, (status: PostStatus) => Promise<{ error?: string }>> = {};
function Card({ name, number }: { name: string; number: number }) {
  const save = useSavePostStatus("acme", (refresh) => refresh());
  useEffect(() => {
    saves[name] = (status) => save(number, status);
  });
  return null;
}

test("two status changes on the roadmap go through posts.update one after the other, in the order made: the page's one queue", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(h(InOrderProvider, null, h(Card, { name: "drag", number: 1 }), h(Card, { name: "menu", number: 1 }))));
  let first!: Promise<unknown>;
  let second!: Promise<unknown>;
  await act(async () => {
    first = saves.drag!("IN_PROGRESS");
    second = saves.menu!("COMPLETED");
  });
  // The second isn't sent while the first is on its way (server actions ran one at a time; tRPC calls don't).
  expect(mutate.mock.calls).toEqual([[{ project: "acme", number: 1, status: "in_progress" }]]);
  await act(async () => answers.shift()!());
  await first;
  expect(mutate.mock.calls).toEqual([[{ project: "acme", number: 1, status: "in_progress" }], [{ project: "acme", number: 1, status: "completed" }]]);
  await act(async () => answers.shift()!());
  await second;
  // Saved, the page again each time: the columns move.
  expect(refresh).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
});

test("a refused or failed change answers its error for the toast, and leaves the page as it is", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(h(Card, { name: "menu", number: 7 })));
  mutate.mockRejectedValueOnce(new Error("offline"));
  expect(await saves.menu!("PLANNED")).toEqual({ error: "Something went wrong. Try again." });
  expect(refresh).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

test("saved, the page's refresh runs in the caller's transition, so its control stays pending till the new status shows", async () => {
  const transition = vi.fn((refresh: () => void) => refresh());
  let save!: ReturnType<typeof useSavePostStatus>;
  function Menu() {
    const saving = useSavePostStatus("acme", transition);
    useEffect(() => {
      save = saving;
    });
    return null;
  }
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(h(Menu)));
  let saved!: Promise<unknown>;
  await act(async () => {
    saved = save(3, "PLANNED");
  });
  await act(async () => answers.shift()!());
  expect(await saved).toEqual({});
  expect(transition).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

const choice = (name: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((item) => item.textContent === name)!;
const asked = () => document.querySelector('[role="alertdialog"]')?.textContent ?? null;
/** Dark mode's row menu, opened: its count asked for, not answered yet. */
async function openedMenu() {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const show = (status: PostStatus) => act(async () => root.render(h(PostStatusMenu, { projectSlug: "acme", number: 7, title: "Dark mode", status })));
  await show("OPEN");
  expect(query).not.toHaveBeenCalled();
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Status: Open"]')!.click());
  expect(query.mock.calls).toEqual([[{ project: "acme", numbers: [7] }]]);
  return { show, close: () => act(async () => root.unmount()) };
}

test("a status chosen before who it emails is known waits in the open menu, then asks with the number: nothing is saved unasked", async () => {
  const menu = await openedMenu();
  await act(async () => choice("Planned").click());
  expect(choice("Planned").getAttribute("aria-disabled")).toBe("true");
  expect(asked()).toBeNull();
  await act(async () => counts[0]!.resolve([{ number: 7, status: "OPEN", emails: { PLANNED: 12_000 } }]));
  expect(asked()).toContain("This emails up to 12000 people who asked for it that it's planned.");
  expect(mutate).not.toHaveBeenCalled();
  await menu.close();
});

test.each([["nobody", 0], ["3 people", 3]])("a status let go of while it waits (Esc) is never moved to nor asked about, when it turns out to email %s; the next choice is its own", async (_, planned) => {
  const menu = await openedMenu();
  await act(async () => choice("Planned").click());
  await act(async () => choice("Planned").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(document.querySelector('[role="menu"]')).toBeNull();
  await act(async () => counts[0]!.resolve([{ number: 7, status: "OPEN", emails: { PLANNED: planned } }]));
  expect(asked()).toBeNull();
  expect(mutate).not.toHaveBeenCalled();
  // Opened again, another status chosen: that one alone goes on.
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Status: Open"]')!.click());
  await act(async () => choice("In progress").click());
  await act(async () => counts[1]!.resolve([{ number: 7, status: "OPEN", emails: { PLANNED: planned, IN_PROGRESS: 0 } }]));
  expect(asked()).toBeNull();
  expect(mutate.mock.calls).toEqual([[{ project: "acme", number: 7, status: "in_progress" }]]);
  await menu.close();
});

test("a status chosen while its count is on the way is let go when the menu leaves the page (Back, its row or the picks gone): nothing is saved", async () => {
  const menu = await openedMenu();
  await act(async () => choice("Planned").click());
  await menu.close();
  await act(async () => counts[0]!.resolve([{ number: 7, status: "OPEN", emails: { PLANNED: 0 } }]));
  expect(mutate).not.toHaveBeenCalled();
});

test("when who a move emails can't be read, it's asked for once more, then the menu says so and nothing is moved; a move that emails nobody doesn't wait", async () => {
  const menu = await openedMenu();
  await act(async () => choice("Completed").click());
  await act(async () => counts[0]!.reject(new Error("offline")));
  expect(toast.error).not.toHaveBeenCalled();
  await act(async () => counts[1]!.reject(new Error("offline")));
  expect(toast.error).toHaveBeenCalledWith("Something went wrong. Try again.");
  expect(asked()).toBeNull();
  expect(mutate).not.toHaveBeenCalled();
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Status: Open"]')!.click());
  await act(async () => choice("Closed").click());
  expect(mutate).toHaveBeenCalledWith({ project: "acme", number: 7, status: "closed" });
  await menu.close();
});

test("a status changed behind the open menu (a refresh): who it emails is read again, never asked with the old status's count", async () => {
  const menu = await openedMenu();
  // Completed when it was read: no move emailed anyone. A teammate reopened it, and the page shows that.
  await act(async () => counts[0]!.resolve([{ number: 7, status: "COMPLETED", emails: { PLANNED: 0, IN_PROGRESS: 0, COMPLETED: 0 } }]));
  await act(async () => choice("Planned").click());
  expect(mutate).not.toHaveBeenCalled();
  await act(async () => counts[1]!.resolve([{ number: 7, status: "OPEN", emails: { PLANNED: 3 } }]));
  expect(asked()).toContain("This emails up to 3 people");
  await menu.close();
});
