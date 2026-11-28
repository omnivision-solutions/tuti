// @vitest-environment happy-dom
import { TRPCClientError } from "@trpc/client";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const mutate = vi.fn();
// One client for the page, as the provider's.
const client = { posts: { update: { mutate } } };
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

const card = { id: "c1", number: 7, title: "Dark mode", status: "PLANNED" as const, votes: 1, board: "Ideas", visibility: "PUBLIC" as const, asking: null, emails: {}, eta: null, owner: null, excerpt: null };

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
  await act(async () => root.unmount());
});
