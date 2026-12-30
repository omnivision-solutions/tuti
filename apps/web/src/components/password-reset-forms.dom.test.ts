// @vitest-environment happy-dom
import { MESSAGES } from "@tuti/shared/messages";
import { TRPCClientError } from "@trpc/client";
import { NextIntlClientProvider } from "next-intl";
import { act, createElement as h, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

/** "Forgot your password?" and "Set new password" (passwordResets.*), against a client whose answers each test scripts. */
const request = vi.fn();
const complete = vi.fn();
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
vi.mock("@/components/trpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/trpc")>()),
  useTRPCClient: () => ({ passwordResets: { request: { mutate: request }, complete: { mutate: complete } } }),
}));

const { ForgotPasswordForm, NewPasswordForm } = await import("./password-reset-forms");

beforeEach(() => vi.clearAllMocks());
afterEach(() => document.body.replaceChildren());

async function render(element: ReactElement) {
  const box = document.createElement("div");
  document.body.append(box);
  await act(async () => createRoot(box).render(h(NextIntlClientProvider, { locale: "en", messages: MESSAGES.en, timeZone: "UTC" } as never, element)));
  return box;
}

/** A refusal or failure as tRPC's client throws it, with the HTTP status the server answered. */
const answered = (status: number, message: string) => new TRPCClientError(message, { result: { error: { message, code: -32000, data: { httpStatus: status } } } } as never);
const said = (box: HTMLElement) => box.querySelector('[data-slot="field-error"]')?.textContent;

test("Forgot your password?: a refusal says the server's why; the server failing, or no answer, says the page's own words", async () => {
  const box = await render(h(ForgotPasswordForm, { failed: false }));
  const ask = async () => {
    box.querySelector<HTMLInputElement>("#email")!.value = "e2e-ada@example.com";
    await act(async () => box.querySelector<HTMLButtonElement>("button[type=submit]")!.click());
  };
  request.mockRejectedValueOnce(answered(429, "We've sent a lot of emails to this address in the last hour. Try again later."));
  await ask();
  expect(said(box)).toBe("We've sent a lot of emails to this address in the last hour. Try again later.");
  request.mockRejectedValueOnce(answered(500, "Something went wrong"));
  await ask();
  expect(said(box)).toBe(MESSAGES.en.auth.emailFailed);
  // Offline: no answer at all.
  request.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await ask();
  expect(said(box)).toBe(MESSAGES.en.auth.emailFailed);
});

test("Set new password: a refusal says the server's why; the server failing, or no answer, says it couldn't", async () => {
  const box = await render(h(NewPasswordForm, { token: "a-token", email: "e2e-ada@example.com" }));
  const set = async () => {
    box.querySelector<HTMLInputElement>("#password")!.value = "a brand new password";
    box.querySelector<HTMLInputElement>("#confirm")!.value = "a brand new password";
    await act(async () => box.querySelector<HTMLButtonElement>("button[type=submit]")!.click());
  };
  complete.mockRejectedValueOnce(answered(400, "Password is too long"));
  await set();
  expect(said(box)).toBe("Password is too long");
  // Too many passwords at once (server/auth/passwords.ts): the link still works, and it says to wait.
  complete.mockRejectedValueOnce(answered(503, "Tuti is busy right now. Try again in a minute."));
  await set();
  expect(said(box)).toBe("Tuti is busy right now. Try again in a minute.");
  complete.mockRejectedValueOnce(answered(500, "Something went wrong"));
  await set();
  expect(said(box)).toBe("Couldn't set the password. Try again.");
  complete.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await set();
  expect(said(box)).toBe("Couldn't set the password. Try again.");
});
