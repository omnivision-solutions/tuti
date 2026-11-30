// @vitest-environment happy-dom
import { MESSAGES } from "@tuti/shared/messages";
import { TRPCClientError } from "@trpc/client";
import { NextIntlClientProvider } from "next-intl";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// The switches' save (emailPreferences.update), answered by each test.
const update = vi.fn();
vi.mock("@/components/trpc", async (original) => ({
  ...(await original<object>()),
  useTRPCClient: () => ({ emailPreferences: { update: { mutate: update } } }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const { EmailSettings } = await import("./email-settings");

/** A portal's Account email switches when a save fails: a refusal says why, anything else in the page's language. */

beforeEach(() => vi.clearAllMocks());
afterEach(() => document.body.replaceChildren());

/** The router's error as the client gets it: its message and HTTP status. */
const failed = (message: string, httpStatus: number) => Object.assign(new TRPCClientError(message), { shape: { message }, data: { httpStatus } });

/** Clicks "Posts I wrote" on an Account page in German, its save answered with `error`; what the toast says. */
async function savedWith(error: unknown) {
  update.mockRejectedValue(error);
  const box = document.body.appendChild(document.createElement("div"));
  const saved = { ownPosts: true, followedPosts: true, changelog: false, unsubscribed: false };
  await act(async () =>
    createRoot(box).render(h(NextIntlClientProvider, { locale: "de", messages: MESSAGES.de, children: h(EmailSettings, { projectSlug: "acme", projectName: "Acme", saved }) })),
  );
  await act(async () => box.querySelector<HTMLElement>("#email-ownPosts")!.click());
  await vi.waitFor(() => expect(toast.error).toHaveBeenCalled());
  return toast.error.mock.calls.at(-1)![0] as string;
}

test("a save the server fails on (a 500), or that never reached it, says the Account page's own line, in the page's language", async () => {
  expect(await savedWith(failed("Something went wrong", 500))).toBe(MESSAGES.de.account.saveFailed);
  expect(await savedWith(new TypeError("Failed to fetch"))).toBe(MESSAGES.de.account.saveFailed);
});

test("a save the server refuses keeps its reason", async () => {
  const reason = "Emails to your address are turned off, so the changelog can't be sent to it.";
  expect(await savedWith(failed(reason, 409))).toBe(reason);
});
