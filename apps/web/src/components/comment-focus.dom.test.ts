// @vitest-environment happy-dom
import { act, createElement as h, type ReactNode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

// Each save answers when the test says so.
let answer = () => {};
const mutate = () => new Promise<object>((resolve) => (answer = () => resolve({})));
const client = { comments: { create: { mutate } }, changelogComments: { update: { mutate } } };
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/components/sign-in-link", () => ({ useSignInHref: () => "/sign-in" }));
vi.mock("@/components/rich-editor", () => ({
  // Made as it shows, as the real one says (Comment waits for it).
  RichEditor: ({ onCreate }: { onCreate: (editor: object, read: object) => void }) => {
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as an editor is made.
    useEffect(() => onCreate({ isEmpty: true, commands: { focus: () => {} } }, {}), []);
    return h("textarea", { role: "textbox" });
  },
}));

const { ChangelogComment } = await import("./changelog-comment");
const { CommentActions, ReplyBox, ReplyThread } = await import("./comment-actions");

const ability = { can: "act" as const, postId: "p", project: "acme", number: 1 };
const doc = { type: "doc" as const, content: [] };
const cases: [what: string, opener: string, thread: ReactNode][] = [
  ["a changelog comment's edit", "Edit your comment", h(ChangelogComment, { projectSlug: "acme", entry: { number: 1 }, commentId: "c", author: "Ada", doc, canEdit: true, canDelete: false, children: null })],
  ["a comment's reply", "Reply to Ada", h(ReplyThread, null, h(CommentActions, { ability, commentId: "c", author: "Ada", likes: 0, liked: false }), h(ReplyBox, { ability, replyTo: "c" }))],
];

test.each(cases)("%s, saved: the focus goes back to its button, unless they've gone on elsewhere meanwhile", async (_what, opener, thread) => {
  const box = document.body.appendChild(document.createElement("div"));
  await act(async () => createRoot(box).render(h("div", null, thread, h("button", { id: "elsewhere" }))));
  const button = () => box.querySelector<HTMLButtonElement>(`[aria-label="${opener}"]`);
  const save = async (meanwhile: () => void) => {
    await act(async () => button()!.click());
    const submit = box.querySelector<HTMLButtonElement>("button[type=submit]")!;
    submit.focus();
    await act(async () => submit.click());
    meanwhile();
    await act(async () => answer());
    expect(box.querySelector("form")).toBeNull();
  };
  await save(() => {});
  expect(document.activeElement).toBe(button());
  const elsewhere = box.querySelector<HTMLElement>("#elsewhere")!;
  await save(() => elsewhere.focus());
  expect(document.activeElement).toBe(elsewhere);
});

test("Reply again while its box is open: the focus goes into the box", async () => {
  const box = document.body.appendChild(document.createElement("div"));
  await act(async () => createRoot(box).render(cases[1]![2]));
  const reply = box.querySelector<HTMLButtonElement>('[aria-label="Reply to Ada"]')!;
  await act(async () => reply.click());
  reply.focus();
  await act(async () => reply.click());
  expect(document.activeElement).toBe(box.querySelector("[role=textbox]"));
});
