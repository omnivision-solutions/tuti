import { expect, test } from "vitest";

import { actAs, redirectTarget, signUp } from "@/test/helpers";

import SignInPage from "./sign-in/page";
import SignUpPage from "./sign-up/page";

const pages = { "sign-in": SignInPage, "sign-up": SignUpPage } as const;
const open = (name: keyof typeof pages, searchParams: Record<string, string> = {}) =>
  pages[name]({ searchParams: Promise.resolve(searchParams), params: Promise.resolve({}) } as never);

/** Sign-in and sign-up ask the router whether someone's signed in to the app (account.get): yes, on to the app; no, the form. */
test.each(Object.keys(pages) as (keyof typeof pages)[])("%s: signed in, straight to the app; signed out, the form (not round to itself)", async (name) => {
  actAs(await signUp("Signed in"));
  expect(await redirectTarget(open(name))).toBe("/app");
  // "Use another account" (on the way somewhere): the form, signed in or not.
  await expect(open(name, { next: "/app/licenses" })).resolves.toBeTruthy();
  actAs(null);
  await expect(open(name)).resolves.toBeTruthy();
});
