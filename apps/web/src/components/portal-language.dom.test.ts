// @vitest-environment happy-dom
import { MESSAGES } from "@tuti/shared/messages";
import { TRPCClientError } from "@trpc/client";
import { NextIntlClientProvider } from "next-intl";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// The switcher's save (readerLanguage.choose), answered by each test.
const choose = vi.fn();
vi.mock("@/components/trpc", async (original) => ({
  ...(await original<object>()),
  useTRPCClient: () => ({ readerLanguage: { choose: { mutate: choose } } }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/de/feedback", useSearchParams: () => new URLSearchParams() }));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const { LanguageList, PortalIntl } = await import("./portal-language");

/** The portal's language switcher when its save fails: a refusal says why, anything else in the page's language. */

beforeEach(() => vi.clearAllMocks());
afterEach(() => document.body.replaceChildren());

/** The router's error as the client gets it: its message and HTTP status. */
const failed = (message: string, httpStatus: number) => Object.assign(new TRPCClientError(message), { shape: { message }, data: { httpStatus } });

/** Picks English in the header's language list on a German page, the save answered with `error`; what the toast says. */
async function chosenWith(error: unknown) {
  choose.mockRejectedValue(error);
  const box = document.body.appendChild(document.createElement("div"));
  await act(async () =>
    createRoot(box).render(h(NextIntlClientProvider, { locale: "de", messages: MESSAGES.de, children: h(LanguageList, { languages: ["en", "de"], current: "de" }) })),
  );
  await act(async () => box.querySelector<HTMLElement>('button[lang="en"]')!.click());
  await vi.waitFor(() => expect(toast.error).toHaveBeenCalled());
  return toast.error.mock.calls.at(-1)![0] as string;
}

test("a switch the server fails on (a 500), or that never reached it, says so in the page's language", async () => {
  expect(await chosenWith(failed("Something went wrong", 500))).toBe(MESSAGES.de.header.languageFailed);
  expect(await chosenWith(new TypeError("Failed to fetch"))).toBe(MESSAGES.de.header.languageFailed);
});

test("a switch the server refuses keeps its reason", async () => {
  expect(await chosenWith(failed("This portal isn't in that language", 400))).toBe("This portal isn't in that language");
});

test("a page in English reads in English without being sent its messages; one in German, inside it, in its own", async () => {
  const box = document.body.appendChild(document.createElement("div"));
  const list = (current: "en" | "de") => h(LanguageList, { languages: ["en", "de"], current });
  const german = h(PortalIntl, { language: "de", teamLanguage: "en", messages: MESSAGES.de, children: list("de") });
  await act(async () => createRoot(box).render(h(PortalIntl, { language: "en", teamLanguage: "en", children: [h("div", { key: "en" }, list("en")), h("div", { key: "de" }, german)] })));
  const names = [...box.querySelectorAll('[role="group"]')].map((group) => group.getAttribute("aria-label"));
  expect(names).toEqual([MESSAGES.en.header.languages, MESSAGES.de.header.languages]);
});
