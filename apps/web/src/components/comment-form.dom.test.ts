// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("@/components/sign-in-link", () => ({ useSignInHref: () => "/sign-in" }));
vi.mock("@/components/rich-editor", () => ({ RichEditor: () => null }));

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
