import { prisma } from "@tuti/db";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { AssistantSettings, ChatVotesSettings } from "@/components/assistant-settings";
import { actAs, createProject, signUp } from "@/test/helpers";

import AnswersSettingsPage from "./page";

/** Settings → Tuti AI → Answers: what journeys can't reach (they run with AI answers: answers-settings.spec.ts). */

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

/** The page's element of `type`, wherever it is. */
function find(node: ReactNode, type: unknown): ReactElement | undefined {
  if (Array.isArray(node)) return node.map((child) => find(child, type)).find(Boolean);
  if (!isValidElement<Record<string, unknown>>(node)) return undefined;
  return node.type === type ? node : Object.values(node.props).map((prop) => find(prop as ReactNode, type)).find(Boolean);
}

test("votes from chat saved, its card is new with the value and How it writes isn't, so its unsaved edits stay", async () => {
  const keys = async () => {
    const page = await AnswersSettingsPage({ params: Promise.resolve({ project: slug }) } as never);
    return { writing: find(page, AssistantSettings)!.key, votes: find(page, ChatVotesSettings)!.key };
  };
  const before = await keys();
  await prisma.project.update({ where: { slug }, data: { chatVotes: false } });
  const after = await keys();
  expect(after.writing).toBe(before.writing);
  expect(after.votes).not.toBe(before.votes);
});
