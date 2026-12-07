import { prisma } from "@tuti/db";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { actAs, addMember, createProject, signUp } from "@/test/helpers";
import { addSampleContent } from "@/test/projects";

import SetupPage from "./page";

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));

/** The first run reads through the router (settings.role, project.get, its steps' reads, customize.preview): owners and admins only. */
test("setup is for owners and admins: each step renders its question and where it is for them, the widget's and team's old steps open Settings; a member's is not found; signed out, the sign-in page", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const open = (step: string) => SetupPage({ params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({ step }) } as never);
  actAs(owner);
  const questions = { from: "Where are you coming from?", use: "What will you use?", brand: "Make it yours" };
  for (const [at, [step, question]] of Object.entries(questions).entries()) {
    const page = renderToStaticMarkup(await open(step));
    expect(page).toContain(`>${question}</h2>`);
    expect(page).toContain(`aria-label="Step ${at + 1} of 3"`);
  }
  // Bookmarks and old links to the steps that left: Settings → Widget (Install first) and Settings → Team.
  await expect(open("widget")).rejects.toMatchObject({ digest: expect.stringMatching(new RegExp(`^NEXT_REDIRECT;replace;/app/${project.slug}/settings/widget;`)) });
  await expect(open("team")).rejects.toMatchObject({ digest: expect.stringMatching(new RegExp(`^NEXT_REDIRECT;replace;/app/${project.slug}/settings/team;`)) });
  actAs(await addMember(project.id, "MEMBER"));
  await expect(open("from")).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  actAs(null);
  await expect(open("from")).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/app\/auth\/sign-in;/) });
});

// "What will you use?": all four ticked while every product is on; sample content offered once (sampleContent.get), and
// only to a team with no import started (imports.get): added, it isn't offered again (Back to the step).
test("setup's What will you use? starts with all four ticked, and offers sample content until the project has it or an import", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const use = async (slug = project.slug) => renderToStaticMarkup(await SetupPage({ params: Promise.resolve({ project: slug }), searchParams: Promise.resolve({ step: "use" }) } as never));
  actAs(owner);
  const page = await use();
  const tiles = page.match(/<input[^>]* name="products"[^>]*>/g)!;
  expect(tiles).toHaveLength(4);
  expect(tiles.filter((tile) => tile.includes('checked=""'))).toHaveLength(4);
  expect(page).toContain("Add sample content to try things with");
  expect(await addSampleContent(project.slug)).toEqual({});
  expect(await use()).not.toContain("Add sample content to try things with");

  // An import running: nothing to offer.
  const importing = await createProject(owner);
  await prisma.dataImport.create({ data: { projectId: importing.id, source: "FEATUREBASE", startedById: owner.id, parts: ["contacts"], step: "contacts" } });
  expect(await use(importing.slug)).not.toContain("Add sample content to try things with");
});
