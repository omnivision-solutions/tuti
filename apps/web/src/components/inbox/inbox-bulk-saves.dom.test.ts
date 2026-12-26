// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

// Each save (conversations.update through tRPC) answered when the test says so.
const answers: (() => void)[] = [];
const update = vi.fn((_input: { number: number }) => new Promise((resolve) => answers.push(() => resolve({}))));
const client = { conversations: { update: { mutate: update } } };
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const { InboxBulk, InboxPicks, InboxSelection, PickConversation } = await import("./inbox-selection");

test("picked conversations are closed five at a time, the rest once those are answered, and said to be closed after them all", async () => {
  const listed = [1, 2, 3, 4, 5, 6, 7].map((number) => ({ number, label: `Conversation ${number}`, closed: false, priority: false, snoozed: false, unblocks: null }));
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      h(InboxPicks, null, h(InboxSelection, { place: "all", listed, children: [h(InboxBulk, { key: "bulk", projectSlug: "acme", open: null, spam: false, team: [], children: null }), ...listed.map(({ number, label }) => h(PickConversation, { key: number, number, label, children: null }))] })),
    ),
  );
  await act(async () => document.querySelector<HTMLInputElement>("[data-pick]")!.click());
  await act(async () => document.querySelector<HTMLInputElement>('[aria-label="Select all"]')!.click());
  await act(async () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Close")!.click());
  const sent = () => update.mock.calls.map(([{ number }]) => number);
  expect(sent()).toEqual([1, 2, 3, 4, 5]);
  // Four answered: the fifth still holds the rest back.
  await act(async () => answers.splice(0, 4).forEach((answer) => answer()));
  expect(sent()).toEqual([1, 2, 3, 4, 5]);
  await act(async () => answers.splice(0).forEach((answer) => answer()));
  expect(sent()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  expect(toast.success).not.toHaveBeenCalled();
  await act(async () => answers.splice(0).forEach((answer) => answer()));
  expect(toast.success).toHaveBeenCalledWith("7 conversations closed", { description: undefined });
  await act(async () => root.unmount());
});
