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

test("while the project can't email its changelog, a subscriber's switch turns it off and stays usable as the page reads it again", async () => {
  update.mockImplementation(async (input: object) => input);
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const page = (changelog: boolean) =>
    root.render(
      h(NextIntlClientProvider, {
        locale: "en",
        messages: MESSAGES.en,
        children: h(EmailSettings, { projectSlug: "acme", projectName: "Acme", saved: { ownPosts: true, followedPosts: true, unsubscribed: false, changelog }, changelogWaiting: true }),
      }),
    );
  await act(async () => page(true));
  const changelog = () => box.querySelector<HTMLInputElement>("#email-changelog")!;
  expect(changelog().disabled).toBe(false);
  expect(box.querySelector("#email-changelog-description")!.textContent).toBe("Acme isn't emailing these for now.");
  await act(async () => changelog().click());
  await vi.waitFor(() => expect(toast.success).toHaveBeenCalled());
  expect(update).toHaveBeenCalledWith({ project: "acme", changelog: false });
  // The save's refresh: the page's read now has it off. The switch stays usable, so it isn't taken away under the keyboard
  // (turning it on again is refused, and says why).
  await act(async () => page(false));
  expect(changelog().checked).toBe(false);
  expect(changelog().disabled).toBe(false);
});

test("while the project can't email its changelog, the switch of someone not getting it can't turn it on", async () => {
  const box = document.body.appendChild(document.createElement("div"));
  const saved = { ownPosts: true, followedPosts: true, unsubscribed: false, changelog: false };
  await act(async () =>
    createRoot(box).render(h(NextIntlClientProvider, { locale: "en", messages: MESSAGES.en, children: h(EmailSettings, { projectSlug: "acme", projectName: "Acme", saved, changelogWaiting: true }) })),
  );
  expect(box.querySelector<HTMLInputElement>("#email-changelog")!.disabled).toBe(true);
});

test("while the project can't email its changelog, a subscriber with Email me nothing on gets their switch back when they turn that off", async () => {
  // The server reaches them again: their changelog subscription is back on.
  update.mockImplementation(async (input: { unsubscribed?: boolean }) => ({ changelog: input.unsubscribed === false }));
  const box = document.body.appendChild(document.createElement("div"));
  const saved = { ownPosts: true, followedPosts: true, unsubscribed: true, changelog: false };
  await act(async () =>
    createRoot(box).render(h(NextIntlClientProvider, { locale: "en", messages: MESSAGES.en, children: h(EmailSettings, { projectSlug: "acme", projectName: "Acme", saved, changelogWaiting: true }) })),
  );
  await act(async () => box.querySelector<HTMLElement>("#email-unsubscribed")!.click());
  await vi.waitFor(() => expect(box.querySelector<HTMLInputElement>("#email-changelog")!.checked).toBe(true));
  // On, so theirs to turn off.
  expect(box.querySelector<HTMLInputElement>("#email-changelog")!.disabled).toBe(false);
});

test("a switch locked while the project couldn't email its changelog unlocks once the page reads that it can", async () => {
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const saved = { ownPosts: true, followedPosts: true, unsubscribed: false, changelog: false };
  const page = (changelogWaiting: boolean) =>
    root.render(h(NextIntlClientProvider, { locale: "en", messages: MESSAGES.en, children: h(EmailSettings, { projectSlug: "acme", projectName: "Acme", saved, changelogWaiting }) }));
  await act(async () => page(true));
  expect(box.querySelector<HTMLInputElement>("#email-changelog")!.disabled).toBe(true);
  // A save's refresh, the project's domain verified meanwhile.
  await act(async () => page(false));
  expect(box.querySelector<HTMLInputElement>("#email-changelog")!.disabled).toBe(false);
});
