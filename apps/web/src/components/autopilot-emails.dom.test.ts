// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

// Each save waits for the test to answer it: saved, or refused.
const answers: { choice: string; answer: (error?: string) => void }[] = [];
const refresh = vi.fn();
vi.mock("@/components/trpc", async (importOriginal) => {
  const { TRPCClientError } = await import("@trpc/client");
  const mutate = ({ choice }: { choice: string }) =>
    new Promise((resolve, reject) =>
      answers.push({
        choice,
        answer: (error) =>
          error ? reject(new TRPCClientError(error, { result: { error: { message: error, code: -32600, data: { code: "BAD_REQUEST", httpStatus: 400 } } } })) : resolve({}),
      }),
    );
  return { ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => ({ account: { setAutopilotEmails: { mutate } } }) };
});
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useRouter: () => ({ refresh }) }));

const { AutopilotEmailsChoice } = await import("./autopilot-settings");

test("a pick saved before a queued one is refused: the page is refreshed as saved, so another tab's later change still shows", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  await act(async () => createRoot(box).render(h(AutopilotEmailsChoice, { choice: "OFF", timeZone: null })));
  const radio = (value: string) => box.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;
  await act(async () => radio("DIGEST").click());
  await act(async () => radio("AS_THEY_HAPPEN").click());
  await act(async () => answers.shift()!.answer());
  expect(answers.map(({ choice }) => choice)).toEqual(["AS_THEY_HAPPEN"]);
  await act(async () => answers.shift()!.answer("Sign in to do this"));
  expect(radio("DIGEST").checked).toBe(true);
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("the choice and its time zone saved elsewhere show once the page refreshes under the open row", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(h(AutopilotEmailsChoice, { choice: "OFF", timeZone: null })));
  await act(async () => root.render(h(AutopilotEmailsChoice, { choice: "DIGEST", timeZone: "Pacific/Chatham" })));
  expect(box.querySelector<HTMLInputElement>('input[value="DIGEST"]')!.checked).toBe(true);
  expect(box.textContent).toContain("Daily at 8 am (Pacific/Chatham).");
});
