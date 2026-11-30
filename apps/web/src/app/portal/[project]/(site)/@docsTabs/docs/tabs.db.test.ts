import { isValidElement } from "react";
import { expect, test, vi } from "vitest";

import { DocsTabsRow } from "@/components/portal-docs";
import { createArticle, createCollection, createTab, publishArticle } from "@/server/operations/docs";
import { call } from "@/test/call";
import { actAs, createProject, onPortalHost, signUp } from "@/test/helpers";

// The home's read (docs.portalPage: its landing article's end, links and more) is never what a search page's tabs need.
vi.mock("@/lib/portal-docs-reads", async (original) => ({
  ...(await original<typeof import("@/lib/portal-docs-reads")>()),
  portalDocsPage: () => {
    throw new Error("A search page's tabs read the docs' home");
  },
}));

const { default: DocsHomeTabs } = await import("./page");

test("a search page's tabs come from its search's read, never the docs' home's", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  onPortalHost(project.slug);
  const as = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  for (const name of ["Guides", "API"]) {
    const tab = await call(createTab, as, { name });
    const collection = await call(createCollection, as, { name: `${name} basics`, tab: tab.slug });
    const { slug } = await call(createArticle, as, { title: `${name} start`, body: "Hello.", collection: collection.slug });
    await call(publishArticle, as, { slug });
  }
  actAs(null);
  const row = await DocsHomeTabs({ params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({ q: "start" }) } as never);
  expect(isValidElement(row) && row.type === DocsTabsRow).toBe(true);
  const { docs, active } = (row as { props: Parameters<typeof DocsTabsRow>[0] }).props;
  expect(docs.tabs.map((tab) => tab.name)).toEqual(["Guides", "API"]);
  expect(active).toBe("guides");
});
