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

test("the ways on to the app's sign-in are nofollow: each /continue makes a new address, so a crawler would never run out", async () => {
  const box = await render(h(AuthForm, { mode: "sign-in", redirectTo: "/", next: "/roadmap", linkProject: "acme", signUp: true, signUpOnApp: true, teamHref: "/continue?redirect=%2Froadmap" }));
  const links = [...box.querySelectorAll('a[href^="/continue"]')];
  expect(links.map((link) => link.getAttribute("rel"))).toEqual(["nofollow", "nofollow", "nofollow"]);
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
