import { expect, test, vi } from "vitest";

import { teamDocs } from "@/server/team-docs";
import { actAs, callerNow, createProject, signUp } from "@/test/helpers";

// The tree as a page read it a moment before a teammate's save: `stale` while set.
const stale = vi.hoisted(() => ({ docs: null as unknown }));
vi.mock("@/server/team-docs", async (original) => {
  const actual = await original<typeof import("@/server/team-docs")>();
  return { ...actual, teamDocs: async (projectId: string) => (stale.docs as Awaited<ReturnType<typeof actual.teamDocs>> | null) ?? actual.teamDocs(projectId) };
});

test("a tab renamed while its Settings load answers where it went, not a 404", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  actAs(owner);
  const caller = await callerNow();
  await caller.tabs.create({ project: project.slug, name: "Guides" });
  stale.docs = await teamDocs(project.id);
  await caller.tabs.update({ project: project.slug, slug: "guides", name: "Handbook" });

  expect(await caller.docs.tab({ project: project.slug, slug: "guides", settings: true })).toEqual({ moved: { to: "handbook" }, tab: null });
});
