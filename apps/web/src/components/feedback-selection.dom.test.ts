// @vitest-environment happy-dom
import type { PostStatus } from "@tuti/db";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

const mutate = vi.fn();
const query = vi.fn();
// One client for the page, as the provider's.
const client = { posts: { update: { mutate }, moveEmails: { query } } };
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const { FeedbackBulk, FeedbackSelection, SelectPost } = await import("./feedback-selection");

afterEach(() => document.body.replaceChildren());

test("Set status chosen before who the picked posts email is known waits in the open menu, then asks with them all counted", async () => {
  const post = (number: number, status: PostStatus) => ({ id: `p${number}`, number, title: `Post ${number}`, status, voteCount: 1, sample: false });
  const listed = [post(1, "OPEN"), post(2, "OPEN"), post(3, "COMPLETED")];
  let answer!: (counted: object) => void;
  query.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(h(FeedbackSelection, { listKey: "all", listed, children: [h(FeedbackBulk, { key: "bar", projectSlug: "acme", boards: [], children: null }), ...listed.map((each) => h(SelectPost, { key: each.id, post: each }))] })),
  );
  for (const each of listed) await act(async () => document.querySelector<HTMLElement>(`[aria-label="Select ${each.title}"]`)!.click());
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Set status"]')!.click());
  expect(query.mock.calls).toEqual([[{ project: "acme", numbers: [1, 2, 3] }]]);
  const planned = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === "Planned");
  await act(async () => planned()!.click());
  expect(planned()!.getAttribute("aria-disabled")).toBe("true");
  await act(async () => answer({ posts: [{ number: 1, status: "OPEN", emails: { PLANNED: 4 } }, { number: 2, status: "OPEN", emails: { PLANNED: 3 } }, { number: 3, status: "COMPLETED", emails: { PLANNED: 0 } }] }));
  expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain("This emails up to 7 people who asked for them that they're planned.");
  expect(mutate).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
