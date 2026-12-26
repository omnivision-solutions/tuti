// @vitest-environment happy-dom
import { TRPCClientError } from "@trpc/client";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const mutate = vi.fn();
// One client for the page, as the provider's.
const query = vi.fn();
const client = { posts: { update: { mutate }, moveEmails: { query } } };
// Whether the board showed its move under way as the page was refreshed (the refresh in the move's transition).
const pendingAtRefresh: boolean[] = [];
const refresh = vi.fn(() => pendingAtRefresh.push(document.querySelector("[data-pending]") !== null));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("sonner", () => ({ toast }));

const { RoadmapBoard } = await import("./roadmap-board");

beforeEach(() => {
  vi.clearAllMocks();
  pendingAtRefresh.length = 0;
});
afterEach(() => document.body.replaceChildren());

const card = { id: "c1", number: 7, title: "Dark mode", status: "PLANNED" as const, votes: 1, board: "Ideas", visibility: "PUBLIC" as const, asking: null, eta: null, owner: null, excerpt: null };

/** A drag's event, with the little of `dataTransfer` the board uses. */
function drag(type: string) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { effectAllowed: "", setData: () => {} } });
  return event;
}

test("a move refused by the server says why and refreshes the page in the move (its card back where it was); then the board isn't busy", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const columns = [
    { status: "PLANNED" as const, posts: [card] },
    { status: "IN_PROGRESS" as const, posts: [] },
    { status: "COMPLETED" as const, posts: [] },
  ];
  await act(async () => root.render(h(RoadmapBoard, { projectSlug: "acme", completedDays: 90, columns })));
  query.mockResolvedValueOnce({ posts: [{ number: 7, status: "PLANNED", emails: { IN_PROGRESS: 0 } }] });
  const message = "Only the project's team can change a post's status";
  mutate.mockRejectedValueOnce(new TRPCClientError(message, { result: { error: { message, code: -32600, data: { code: "FORBIDDEN", httpStatus: 403 } } } }));
  // Dragged from Planned to In progress (which emails nobody here, so it goes without asking).
  await act(async () => document.querySelector('[data-card="c1"]')!.dispatchEvent(drag("dragstart")));
  await act(async () => document.querySelector('section[aria-label="In progress"]')!.dispatchEvent(drag("drop")));
  expect(mutate).toHaveBeenCalledWith({ project: "acme", number: 7, status: "in_progress" });
  expect(toast.error).toHaveBeenCalledWith(message);
  // Refreshed once, while the move was still under way: the board shows what's saved before it's free again.
  expect(pendingAtRefresh).toEqual([true]);
  expect(document.querySelector("[data-pending]")).toBeNull();
  expect(document.querySelector('section[aria-label="Planned"] [data-card="c1"]')).not.toBeNull();
  await act(async () => root.unmount());
});

/** Drags card `id` onto column `to`. */
async function move(id: string, to: string) {
  await act(async () => document.querySelector(`[data-card="${id}"]`)!.dispatchEvent(drag("dragstart")));
  await act(async () => document.querySelector(`section[aria-label="${to}"]`)!.dispatchEvent(drag("drop")));
}
const cards = (column: string) => [...document.querySelectorAll<HTMLElement>(`section[aria-label="${column}"] [data-card]`)].map((each) => each.dataset.card);
/**
 * Each save's answer, when the test gives it: saved, or refused with an error. Who a move emails (`emails`, by post number;
 * else nobody) is read as the drag starts, and there by the drop.
 */
function heldSaves(emails: Record<number, object> = {}) {
  query.mockImplementation(async ({ numbers }: { numbers: number[] }) => ({ posts: numbers.map((number) => ({ number, status: "PLANNED", emails: emails[number] ?? {} })) }));
  const answers: ((error?: Error) => void)[] = [];
  mutate.mockImplementation(() => new Promise((resolve, reject) => answers.push((error) => (error ? reject(error) : resolve({})))));
  return answers;
}

test("cards moved one after another are in their new columns before they're saved, in the order the page then has; a question about one stays while another saves; confirmed with a key and refused, the focus goes back with it", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const ada = { ...card, id: "c2", number: 8, title: "Night theme", votes: 5 };
  const columns = [
    { status: "PLANNED" as const, posts: [ada, card] },
    { status: "IN_PROGRESS" as const, posts: [{ ...card, id: "c3", number: 9, status: "IN_PROGRESS" as const, votes: 3 }, { ...card, id: "c4", number: 2, status: "IN_PROGRESS" as const }] },
    { status: "COMPLETED" as const, posts: [] },
  ];
  await act(async () => root.render(h(RoadmapBoard, { projectSlug: "acme", completedDays: 90, columns })));
  const answers = heldSaves({ 8: { COMPLETED: 1 } });
  // One vote, and newer than the other with one: between the two there.
  await move("c1", "In progress");
  expect([cards("Planned"), cards("In progress")]).toEqual([["c2"], ["c3", "c1", "c4"]]);
  // Asked about (it emails someone) while the first saves: it stays where it is, and its question stays as that lands.
  await move("c2", "Completed");
  const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((button) => button.textContent === name);
  const mark = () => button("Mark completed");
  expect(cards("Completed")).toEqual([]);
  // It can be answered, either way, while the first still saves.
  const off = () => [mark()!.getAttribute("aria-disabled") === "true", button("Cancel")!.disabled];
  expect(off()).toEqual([false, false]);
  await act(async () => answers[0]!());
  expect(off()).toEqual([false, false]);
  await act(async () => mark()!.click());
  expect(cards("Completed")).toEqual(["c2"]);
  expect(mutate).toHaveBeenLastCalledWith({ project: "acme", number: 8, status: "completed" });
  await act(async () => answers[1]!(new TRPCClientError("offline")));
  expect(cards("Planned")).toEqual(["c2", "c1"]);
  expect(document.activeElement).toBe(document.querySelector('[data-card="c2"] [aria-label="Status: Planned"]'));
  await act(async () => root.unmount());
});

test("a card refused while the next one saves goes back alone; the next one stays, as the page has it meanwhile", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const render = (title: string) =>
    act(async () =>
      root.render(
        h(RoadmapBoard, {
          projectSlug: "acme",
          completedDays: 90,
          columns: [
            { status: "PLANNED" as const, posts: [{ ...card, id: "c2", number: 8, title }, card] },
            { status: "IN_PROGRESS" as const, posts: [] },
            { status: "COMPLETED" as const, posts: [] },
          ],
        }),
      ),
    );
  await render("Night theme");
  const answers = heldSaves();
  await move("c1", "In progress");
  await move("c2", "In progress");
  expect(cards("In progress")).toEqual(["c2", "c1"]);
  await act(async () => answers[0]!(new TRPCClientError("offline")));
  expect([cards("Planned"), cards("In progress")]).toEqual([["c1"], ["c2"]]);
  // Renamed by a teammate as it saves.
  await render("Dark theme");
  expect(document.querySelector('section[aria-label="In progress"] [data-card="c2"]')!.textContent).toContain("Dark theme");
  await act(async () => answers[1]!());
  await act(async () => root.unmount());
});

test("a card dropped before who it emails is known waits, then asks; when that can't be read it stays where it was, and the board says so", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const columns = [
    { status: "PLANNED" as const, posts: [card] },
    { status: "IN_PROGRESS" as const, posts: [] },
    { status: "COMPLETED" as const, posts: [] },
  ];
  await act(async () => root.render(h(RoadmapBoard, { projectSlug: "acme", completedDays: 90, columns })));
  const dropped = async () => {
    await act(async () => document.querySelector('[data-card="c1"]')!.dispatchEvent(drag("dragstart")));
    await act(async () => document.querySelector('section[aria-label="In progress"]')!.dispatchEvent(drag("drop")));
  };
  query.mockRejectedValue(new Error("offline"));
  await dropped();
  expect(toast.error).toHaveBeenCalledWith("Something went wrong. Try again.");
  let answer!: (counted: object) => void;
  query.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await dropped();
  expect(document.querySelector("[data-pending]")).not.toBeNull();
  await act(async () => answer({ posts: [{ number: 7, status: "PLANNED", emails: { IN_PROGRESS: 2 } }] }));
  expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain("This emails up to 2 people who asked for it that it's in progress.");
  expect(document.querySelector("[data-pending]")).toBeNull();
  expect(mutate).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

test("a card can't be moved again while its own move saves, dragged or from its menu (who that emails is read from the old status); others can, and it can once that's saved", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const columns = [
    { status: "PLANNED" as const, posts: [{ ...card, id: "c2", number: 8 }] },
    { status: "IN_PROGRESS" as const, posts: [{ ...card, status: "IN_PROGRESS" as const }] },
    { status: "COMPLETED" as const, posts: [] },
  ];
  await act(async () => root.render(h(RoadmapBoard, { projectSlug: "acme", completedDays: 90, columns })));
  const answers = heldSaves();
  // What the server has: c1's status moves only as its save is answered. Forward from Open or Planned, it emails someone.
  let status = "IN_PROGRESS";
  query.mockImplementation(async ({ numbers }: { numbers: number[] }) => ({ posts: numbers.map((number) => ({ number, status: number === 7 ? status : "PLANNED", emails: number === 7 ? { PLANNED: 1, IN_PROGRESS: 1 } : {} })) }));
  const menu = () => document.querySelector<HTMLElement>('[data-card="c1"] [aria-label^="Status:"]')!;
  const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  const question = () => document.querySelector('[role="alertdialog"]')?.textContent;

  // Dragged back, then forward again before that's saved: neither way does anything, but its menu can have the focus.
  await move("c1", "Planned");
  await move("c1", "In progress");
  await act(async () => menu().click());
  expect([cards("Planned"), items().length, mutate.mock.calls.length]).toEqual([["c2", "c1"], 0, 1]);
  menu().focus();
  expect(document.activeElement).toBe(menu());
  await move("c2", "In progress");
  expect(cards("In progress")).toEqual(["c2"]);
  // Saved, the other's still on its way: it's moved from where it is now, so it asks.
  status = "PLANNED";
  await act(async () => answers[0]!());
  await move("c1", "In progress");
  expect(question()).toContain("This emails up to 1 person who asked for it that it's in progress.");
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="alertdialog"] button')].find((button) => button.textContent === "Cancel")!.click());
  await act(async () => answers[1]!());

  // Moved from its menu, it isn't dragged meanwhile either.
  status = "IN_PROGRESS";
  await act(async () => menu().click());
  await act(async () => items().find((item) => item.textContent === "Open")!.click());
  expect(mutate).toHaveBeenLastCalledWith({ project: "acme", number: 7, status: "open" });
  await move("c1", "Planned");
  expect(mutate).toHaveBeenCalledTimes(3);
  expect(cards("In progress")).toContain("c1");
  status = "OPEN";
  await act(async () => answers[2]!());
  expect(question()).toBeUndefined();
  await move("c1", "Planned");
  expect(question()).toContain("This emails up to 1 person who asked for it that it's planned.");
  await act(async () => root.unmount());
});

test("a card dragged, then moved from its menu, is where the menu put it, though another card still saves", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const columns = [
    { status: "PLANNED" as const, posts: [{ ...card, id: "c2", number: 8 }, card] },
    { status: "IN_PROGRESS" as const, posts: [] },
    { status: "COMPLETED" as const, posts: [] },
  ];
  await act(async () => root.render(h(RoadmapBoard, { projectSlug: "acme", completedDays: 90, columns })));
  const answers = heldSaves();
  await move("c1", "In progress");
  await move("c2", "In progress");
  await act(async () => answers[0]!());
  await act(async () => document.querySelector<HTMLElement>('[data-card="c1"] [aria-label^="Status:"]')!.click());
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((item) => item.textContent === "Planned")!.click());
  expect(mutate).toHaveBeenLastCalledWith({ project: "acme", number: 7, status: "planned" });
  await act(async () => answers[2]!());
  expect([cards("Planned"), cards("In progress")]).toEqual([["c1"], ["c2"]]);
  await act(async () => answers[1]!());
  await act(async () => root.unmount());
});

test("while who a dropped card emails is on its way, nothing else is moved: not that card, nor another, whose question it could take the place of", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const columns = [
    { status: "PLANNED" as const, posts: [{ ...card, id: "c2", number: 8 }] },
    { status: "IN_PROGRESS" as const, posts: [] },
    { status: "COMPLETED" as const, posts: [{ ...card, status: "COMPLETED" as const }] },
  ];
  await act(async () => root.render(h(RoadmapBoard, { projectSlug: "acme", completedDays: 90, columns })));
  heldSaves();
  let answer!: (counted: object) => void;
  query.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  await move("c1", "Planned");
  await move("c1", "In progress");
  await move("c2", "Completed");
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  await act(async () => answer({ posts: [{ number: 7, status: "COMPLETED", emails: {} }] }));
  expect(mutate.mock.calls).toEqual([[{ project: "acme", number: 7, status: "planned" }]]);
  // There: another can be, though the first still saves.
  await move("c2", "Completed");
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
  await act(async () => root.unmount());
});

test("a card dropped before who it emails is known isn't moved once the board has gone (Back)", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const columns = [
    { status: "PLANNED" as const, posts: [card] },
    { status: "IN_PROGRESS" as const, posts: [] },
    { status: "COMPLETED" as const, posts: [] },
  ];
  await act(async () => root.render(h(RoadmapBoard, { projectSlug: "acme", completedDays: 90, columns })));
  let answer!: (counted: object) => void;
  query.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await act(async () => document.querySelector('[data-card="c1"]')!.dispatchEvent(drag("dragstart")));
  await act(async () => document.querySelector('section[aria-label="In progress"]')!.dispatchEvent(drag("drop")));
  await act(async () => root.unmount());
  await act(async () => answer({ posts: [{ number: 7, status: "PLANNED", emails: { IN_PROGRESS: 0 } }] }));
  expect(mutate).not.toHaveBeenCalled();
});

test("a card dragged over the columns draws no card again: it's marked, and the column it's over, till the drag ends without a drop (Escape)", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  // Counts the cards drawn, each reading its title.
  let drawn = 0;
  const counted = { ...card, get title() { return drawn++, "Dark mode"; } };
  const columns = [
    { status: "PLANNED" as const, posts: [counted] },
    { status: "IN_PROGRESS" as const, posts: [] },
    { status: "COMPLETED" as const, posts: [] },
  ];
  await act(async () => root.render(h(RoadmapBoard, { projectSlug: "acme", completedDays: 90, columns })));
  heldSaves();
  const send = (selector: string, type: string) => act(async () => document.querySelector(selector)!.dispatchEvent(drag(type)));
  const column = (name: string) => `section[aria-label="${name}"]`;
  const marked = () => [...document.querySelectorAll("[data-dragged], [data-over]")].map((each) => each.getAttribute("aria-label") ?? each.getAttribute("data-card"));
  expect(drawn).toBeGreaterThan(0);
  drawn = 0;
  await send('[data-card="c1"]', "dragstart");
  await send(column("Planned"), "dragover");
  const from = marked();
  await send(column("Planned"), "dragleave");
  await send(column("In progress"), "dragover");
  const to = marked();
  await send('[data-card="c1"]', "dragend");
  expect(drawn).toBe(0);
  expect([from, to, marked()]).toEqual([["Planned", "c1"], ["c1", "In progress"], []]);
  // Over: something else dragged in isn't taken for it.
  await send(column("In progress"), "dragover");
  await send(column("In progress"), "drop");
  expect([marked(), mutate.mock.calls]).toEqual([[], []]);
  await act(async () => root.unmount());
});
