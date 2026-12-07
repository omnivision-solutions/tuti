import { isValidElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { actAs, createProject, signUp } from "@/test/helpers";

import AnswersSettingsPage from "./page";

/** Settings → Tuti AI → Answers' Knowledge on a server without AI answers (journeys run with them: answers-settings.spec.ts). */

let slug: string;
afterEach(() => {
  vi.unstubAllEnvs();
});
beforeEach(async () => {
  const owner = await signUp("Owner");
  slug = (await createProject(owner)).slug;
  actAs(owner);
});

/** The text the page's own elements hold, client components' props included (they're not rendered here). */
function text(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(text).join(" ");
  if (isValidElement<Record<string, unknown>>(node)) return Object.values(node.props).map((prop) => text(prop as ReactNode)).join(" ");
  return typeof node === "string" || typeof node === "number" ? String(node) : "";
}

test("without AI on the server, Knowledge says it isn't set up rather than counting what nothing answers from", async () => {
  vi.stubEnv("OPENAI_API_KEY", "");
  const page = text(await AnswersSettingsPage({ params: Promise.resolve({ project: slug }) } as never));
  expect(page).toContain("Not set up on this server.");
  expect(page).not.toContain("None published");
  // How it writes can still be set.
  expect(page).toContain("How it writes");
});
