import { isValidElement } from "react";
import { expect, test } from "vitest";

import { InOrderProvider } from "@/components/trpc";
import { actAs, createProject, signUp } from "@/test/helpers";

import DocsLayout from "./layout";

/**
 * Saves through tRPC don't wait for each other as server actions did: every docs page gives its saves one queue
 * (useInOrder), so the tree's moves and the page's forms and lists (an article dragged in a collection's list, then moved
 * from the tree) land in the order made.
 */
test("the docs' layout keeps the tree's and the page's saves in one queue", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  actAs(owner);
  const layout = await DocsLayout({ children: null, params: Promise.resolve({ project: project.slug }) } as never);
  expect(isValidElement(layout) && layout.type).toBe(InOrderProvider);
});
