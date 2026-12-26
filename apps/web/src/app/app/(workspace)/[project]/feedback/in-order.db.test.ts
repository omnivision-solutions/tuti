import { isValidElement, type ReactNode } from "react";
import { expect, test } from "vitest";

import { StatusSaves } from "@/components/post-status-select";
import { InOrderProvider } from "@/components/trpc";
import { actAs, createProject, signUp } from "@/test/helpers";

import FeedbackPage from "./page";
import RoadmapPage from "./roadmap/page";

/**
 * Saves through tRPC don't wait for each other as server actions did: each Feedback page that saves from more than one
 * component gives them one queue (useInOrder). On the list, a post's row menu and the open post's Status; on the
 * Roadmap, a card's drag and its menu. (Boards' Turn on and Turn off are on Settings' Boards & tags, whose SettingsPane is
 * one queue.)
 */
function contains(node: ReactNode, type: unknown): boolean {
  if (Array.isArray(node)) return node.some((child) => contains(child, type));
  if (!isValidElement<{ children?: ReactNode }>(node)) return false;
  return node.type === type || contains(node.props.children, type);
}

test("Feedback's list (a post open beside it) and its Roadmap keep their saves in one queue", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  actAs(owner);
  const props = (searchParams: Record<string, string>) => ({ params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve(searchParams) }) as never;
  const list = await FeedbackPage(props({ post: "1" }));
  // The whole page: its rows and the open post's pane.
  expect(isValidElement(list) && list.type).toBe(InOrderProvider);
  // And off for a post while another of them saves its status (feedback-bulk-saves.dom.test.ts).
  expect(contains(list, StatusSaves)).toBe(true);
  expect(contains(await RoadmapPage(props({})), InOrderProvider)).toBe(true);
});

test("the Roadmap with a board in its address no board has (too long for any) shows every board, not an error", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  actAs(owner);
  const props = { params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({ board: "x".repeat(300) }) } as never;
  await expect(RoadmapPage(props)).resolves.toBeTruthy();
});

test("Feedback's list with an address past what it reads (a page far past the last, a board and group too long for any) shows the list, not an error", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  actAs(owner);
  const props = { params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({ page: "1000001", board: "x".repeat(300), group: "y".repeat(300) }) } as never;
  await expect(FeedbackPage(props)).resolves.toBeTruthy();
});
