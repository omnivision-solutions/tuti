import { MESSAGES } from "@tuti/shared/messages";
import { expect, test, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const { default: RootLayout } = await import("./layout");

test("the root layout doesn't write the English messages into every page's HTML", async () => {
  // Its elements' props are what a response carries for the browser, a redirect's too.
  const sent = JSON.stringify(await RootLayout({ children: "the page", params: Promise.resolve({}) }));
  expect(sent).toContain("the page");
  // One no page shows: only emails do.
  expect(sent).not.toContain(MESSAGES.en.emails.signInPreview);
});
