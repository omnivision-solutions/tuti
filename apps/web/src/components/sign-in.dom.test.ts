// @vitest-environment happy-dom
import { MESSAGES } from "@tuti/shared/messages";
import { TRPCClientError } from "@trpc/client";
import { NextIntlClientProvider } from "next-intl";
import { act, createElement as h, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

/** A portal's sign-in by link (signInLinks.*), against a client whose answers each test scripts. */
const send = vi.fn();
const confirm = vi.fn();
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/trpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/trpc")>()),
  useTRPCClient: () => ({ signInLinks: { send: { mutate: send }, confirm: { mutate: confirm } } }),
}));

const { AuthForm } = await import("./auth-form");
const { ForgotPasswordForm } = await import("./password-reset-forms");
const { SignInLinkConfirm } = await import("./sign-in-link-confirm");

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

test("Email me a sign-in link: a refusal says the server's why; the server failing, or no answer, says the portal's own words", async () => {
  const box = await render(h(AuthForm, { mode: "sign-in", redirectTo: "/", linkProject: "acme" }));
  const ask = async () => {
    box.querySelector<HTMLInputElement>("#email")!.value = "e2e-ada@example.com";
    await act(async () => box.querySelector("form")!.requestSubmit());
  };
  const said = () => box.querySelector('[data-slot="field-error"]')?.textContent;
  send.mockRejectedValueOnce(answered(429, "We've sent a lot of emails to this address in the last hour. Try again later."));
  await ask();
  expect(said()).toBe("We've sent a lot of emails to this address in the last hour. Try again later.");
  send.mockRejectedValueOnce(answered(500, "Something went wrong"));
  await ask();
  expect(said()).toBe(MESSAGES.en.auth.emailFailed);
  // Offline: no answer at all.
  send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await ask();
  expect(said()).toBe(MESSAGES.en.auth.emailFailed);
});

test("every link that carries a way back is nofollow: each /continue makes a new address, so a crawler would never run out", async () => {
  const back = { redirectTo: "/", next: "/roadmap" };
  const portal = { ...back, linkProject: "acme", signUp: true };
  const app = { ...back, pages: "/app/auth", signUp: true, forgotPassword: true, forgotPasswordHref: "/app/auth/forgot-password?next=%2Froadmap" };
  const box = await render(
    h("div", null, [
      h(AuthForm, { key: 1, mode: "sign-in", ...portal, signUpOnApp: true, teamHref: "/continue?redirect=%2Froadmap" }),
      h(AuthForm, { key: 2, mode: "sign-in", ...portal }),
      h(AuthForm, { key: 3, mode: "sign-up", ...portal }),
      h(AuthForm, { key: 4, mode: "sign-in", ...app, socialError: { message: "No", reset: true } }),
      h(AuthForm, { key: 5, mode: "sign-up", ...app }),
      h(ForgotPasswordForm, { key: 6, failed: false, next: "/roadmap" }),
    ]),
  );
  const links = [...box.querySelectorAll('a[href*="next="], a[href*="redirect="]')].map((link) => `${link.getAttribute("href")} ${link.getAttribute("rel")}`);
  expect(links).toEqual([
    "/continue?redirect=%2Froadmap nofollow",
    "/continue?redirect=%2Froadmap&sign-up=1 nofollow",
    "/continue?redirect=%2Froadmap nofollow",
    "/continue?redirect=%2Froadmap nofollow",
    "/sign-up?next=%2Froadmap nofollow",
    "/continue?redirect=%2Froadmap&sign-up=1 nofollow",
    "/sign-in?next=%2Froadmap nofollow",
    "/app/auth/forgot-password?next=%2Froadmap nofollow",
    "/app/auth/forgot-password?next=%2Froadmap nofollow",
    "/app/auth/sign-up?next=%2Froadmap nofollow",
    "/app/auth/sign-in?next=%2Froadmap nofollow",
    "/sign-in?next=%2Froadmap nofollow",
  ]);
});

test("Sign in on the link's page: each failed try says so anew (a new alert, announced again), and the button stays", async () => {
  const box = await render(h(SignInLinkConfirm, { token: "a-token", next: "/" }));
  const press = () => act(async () => box.querySelector("form")!.requestSubmit());
  confirm.mockRejectedValue(new TypeError("Failed to fetch"));
  await press();
  const first = box.querySelector('[role="alert"]');
  expect(first?.textContent).toBe(MESSAGES.en.auth.signInFailed);
  await press();
  const second = box.querySelector('[role="alert"]');
  expect(second?.textContent).toBe(MESSAGES.en.auth.signInFailed);
  expect(second).not.toBe(first);
  expect(box.querySelector("button")?.textContent).toBe(MESSAGES.en.header.signIn);
});
