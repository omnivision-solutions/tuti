// @vitest-environment happy-dom
import { act, createElement as h, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

// Each save (posts.update, posts.merge through tRPC) answered when the test says so.
const answers: (() => void)[] = [];
const held = () => vi.fn((_input: { number: number }) => new Promise((resolve) => answers.push(() => resolve({}))));
const update = held();
const merge = held();
const client = { posts: { update: { mutate: update }, merge: { mutate: merge } } };
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const { FeedbackBulk, FeedbackSelection, SelectPost } = await import("./feedback-selection");
const { InOrderProvider, useInOrder } = await import("./trpc");

afterEach(() => document.body.replaceChildren());

test("picked posts move five at a time as one save in the page's order, a row's own status picked meanwhile after them all; a merge goes one at a time", async () => {
  const posts = [1, 2, 3, 4, 5, 6, 7].map((number) => ({ id: `p${number}`, number, title: `Post ${number}`, status: "OPEN" as const, voteCount: 0, emails: {}, sample: false }));
  let inOrder!: ReturnType<typeof useInOrder>;
  // A row's own status menu, as far as its save goes.
  function Row() {
    const shared = useInOrder();
    useEffect(() => {
      inOrder = shared;
    });
    return null;
  }
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const list = posts.map((post) => h(SelectPost, { key: post.id, post }));
  await act(async () =>
    root.render(h(InOrderProvider, null, h(Row), h(FeedbackSelection, { listKey: "all", listed: posts, children: [h(FeedbackBulk, { key: "bulk", projectSlug: "acme", boards: [{ slug: "bugs", name: "Bugs" }], children: null }), ...list] }))),
  );
  const pickAll = async () => {
    for (const box of document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) await act(async () => box.click());
  };
  const press = (role: string, name: string) => act(async () => [...document.querySelectorAll<HTMLElement>(role)].find((each) => each.textContent!.startsWith(name))!.click());
  const sent = (save: typeof update) => save.mock.calls.map(([{ number }]) => number);
  const answer = () => act(async () => answers.splice(0).forEach((each) => each()));

  await pickAll();
  await press("button", "Move to board");
  await press('[role="menuitem"]', "Bugs");
  expect(sent(update)).toEqual([1, 2, 3, 4, 5]);
  const own = inOrder(() => client.posts.update.mutate({ number: 3 }));
  await answer();
  expect(sent(update)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  await answer();
  expect(sent(update)).toEqual([1, 2, 3, 4, 5, 6, 7, 3]);
  await answer();
  await own;

  await pickAll();
  await press("button", "Merge…");
  await press('[role="alertdialog"] button', "Merge into #1");
  expect(sent(merge)).toEqual([2]);
  await answer();
  expect(sent(merge)).toEqual([2, 3]);
  await act(async () => root.unmount());
});
