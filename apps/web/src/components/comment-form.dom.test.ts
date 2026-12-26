// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { expect, test, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("@/components/sign-in-link", () => ({ useSignInHref: () => "/sign-in" }));
/** The editor's script coming in: its box made (RichEditor's onCreate). */
let editorMade = () => {};
vi.mock("@/components/rich-editor", () => ({
  RichEditor: ({ onCreate }: { onCreate: (editor: object, read: object) => void }) => ((editorMade = () => onCreate({ isEmpty: true }, {})), null),
}));

const { CommentForm } = await import("./comment-form");

/** The team's reply form, rendered in the browser (so hydrated: before then the switch is off for everyone). */
const emailVoters = (voters: number | "paused") => {
  const container = document.createElement("div");
  act(() => createRoot(container).render(createElement(CommentForm, { postId: "p", notes: true, voters })));
  return { text: container.textContent ?? "", switch: container.querySelector<HTMLInputElement>('input[name="emailVoters"]')! };
};

test("while the project's email is paused, Email voters is off, can't be turned on, and says why", () => {
  const paused = emailVoters("paused");
  expect(paused.text).toContain("your project's email is paused");
  expect(paused.switch.disabled).toBe(true);
  expect(paused.switch.checked).toBe(false);
  expect(paused.text).not.toContain("Comment and email");
  // With voters to email, it can be.
  expect(emailVoters(3).switch.disabled).toBe(false);
});

test.each([false, true])("Comment pressed before there's a box to write in sends nothing, and never looks off for it, from the page's first HTML on (docked: %s)", async (docked) => {
  const sent = vi.fn(async () => ({}));
  const form = createElement(CommentForm, { postId: "p", action: sent, docked });
  const container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderToString(form);
  const on = () => {
    const button = container.querySelector<HTMLButtonElement>("button[type=submit]")!;
    expect([button.disabled, button.getAttribute("aria-disabled") === "true", button.hasAttribute("data-disabled")]).toEqual([false, false, false]);
    return button;
  };
  on();
  container.replaceChildren();
  await act(async () => createRoot(container).render(form));
  const button = on();
  await act(async () => button.click());
  expect(sent).not.toHaveBeenCalled();
  on();
  await act(async () => editorMade());
  await act(async () => button.click());
  expect(sent).toHaveBeenCalledOnce();
});
