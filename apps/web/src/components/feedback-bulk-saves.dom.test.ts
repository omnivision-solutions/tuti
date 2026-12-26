// @vitest-environment happy-dom
import { act, createElement as h, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

// Each save (posts.update, posts.merge through tRPC) answered when the test says so.
const answers: (() => void)[] = [];
const held = () => vi.fn((_input: { number: number }) => new Promise((resolve) => answers.push(() => resolve({}))));
const update = held();
const merge = held();
const query = vi.fn(async ({ numbers }: { numbers: number[] }) => ({ posts: numbers.map((number) => ({ number, status: "IN_PROGRESS", emails: {} })) }));
const client = { posts: { update: { mutate: update }, merge: { mutate: merge }, moveEmails: { query } } };
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const { FeedbackBulk, FeedbackSelection, SelectPost } = await import("./feedback-selection");
const { PostStatusMenu, PostStatusSelect, StatusSaves } = await import("./post-status-select");
const { InOrderProvider, useInOrder } = await import("./trpc");

afterEach(() => {
  document.body.replaceChildren();
  vi.clearAllMocks();
  answers.length = 0;
});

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
  // Answered to the end: React holds every later transition while one is under way, the next test's too.
  while (answers.length > 0) await answer();
  await act(async () => root.unmount());
});

test("while a post's status saves from one place it can't be set from another (it would be judged by the status before, and email people unasked): the picked rows' menus and the pane while Set status saves, Set status while a row's menu does", async () => {
  const posts = [1, 2, 3].map((number) => ({ id: `p${number}`, number, title: `Post ${number}`, status: "IN_PROGRESS" as const, voteCount: 0, sample: false }));
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const row = (post: (typeof posts)[number]) =>
    h("li", { key: post.id }, h(SelectPost, { post }), h(PostStatusMenu, { projectSlug: "acme", number: post.number, title: post.title, status: post.status, badge: false }));
  await act(async () =>
    root.render(
      h(InOrderProvider, null, h(StatusSaves, null,
        h(FeedbackSelection, { listKey: "all", listed: posts, children: [h(FeedbackBulk, { key: "bulk", projectSlug: "acme", boards: [], children: null }), ...posts.map(row)] }),
        // The second, open beside the list.
        h(PostStatusSelect, { projectSlug: "acme", number: 2, title: "Post 2", status: "IN_PROGRESS", emails: { PLANNED: 3 } }),
      )),
    ),
  );
  const menu = (number: number) => document.querySelectorAll<HTMLElement>('li [aria-label^="Status:"]')[number - 1]!;
  const pane = () => document.querySelector<HTMLButtonElement>('[role="combobox"]')!;
  const setStatus = () => document.querySelector<HTMLElement>('[aria-label="Set status"]')!;
  const off = (control: HTMLElement) => control.getAttribute("aria-disabled") === "true" || control.hasAttribute("disabled");
  const items = (role: string) => [...document.querySelectorAll<HTMLElement>(`[role="${role}"]`)];
  const pick = (number: number) => act(async () => document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[number - 1]!.click());
  const answer = () => act(async () => answers.splice(0).forEach((each) => each()));
  await pick(1);
  await pick(2);
  await act(async () => setStatus().click());
  await act(async () => items("menuitem").find((item) => item.textContent === "Open")!.click());
  expect(update).toHaveBeenCalledTimes(2);
  // The third isn't among them: its menu works.
  expect([off(menu(1)), off(menu(2)), off(pane()), off(menu(3))]).toEqual([true, true, true, false]);
  await act(async () => menu(1).click());
  expect(items("menuitemradio")).toEqual([]);
  await answer();
  expect([off(menu(1)), off(menu(2)), off(pane())]).toEqual([false, false, false]);

  // The other way round: a row's own saving, then picked.
  await act(async () => menu(1).click());
  await act(async () => items("menuitemradio").find((item) => item.textContent === "Closed")!.click());
  expect(update).toHaveBeenLastCalledWith({ project: "acme", number: 1, status: "closed" });
  await pick(3);
  expect(off(setStatus())).toBe(false);
  await pick(1);
  expect(off(setStatus())).toBe(true);
  await answer();
  expect(off(setStatus())).toBe(false);

  // Merged into the first: it's getting the third's voters, whom its own move would email uncounted.
  await act(async () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Merge…")!.click());
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="alertdialog"] button')].find((button) => button.textContent === "Merge into #1")!.click());
  expect([off(menu(1)), off(menu(3)), off(menu(2))]).toEqual([true, true, false]);
  await answer();
  expect(off(menu(1))).toBe(false);
  await act(async () => root.unmount());
});
