import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { actAs, addMember, createProject, signUp } from "@/test/helpers";
import { addSampleContent } from "@/test/projects";

import SetupPage from "./page";

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));

/** The first run reads through the router (settings.role, project.get, its steps' reads): owners and admins only. */
test("setup is for owners and admins: each step renders for them; a member's is not found; signed out, the sign-in page", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const open = (step: string) => SetupPage({ params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({ step }) } as never);
  actAs(owner);
  for (const step of ["from", "use", "widget", "team"]) {
    expect(renderToStaticMarkup(await open(step))).toContain(project.name);
  }
  actAs(await addMember(project.id, "MEMBER"));
  await expect(open("from")).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  actAs(null);
  await expect(open("from")).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/app\/auth\/sign-in;/) });
});

// "What will you use?" offers sample content once (sampleContent.get): added, it isn't offered again (Back to the step).
test("setup's What will you use? offers sample content until the project has it", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const use = async () => renderToStaticMarkup(await SetupPage({ params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({ step: "use" }) } as never));
  actAs(owner);
  expect(await use()).toContain("Add sample content to try things with");
  expect(await addSampleContent(project.slug)).toEqual({});
  expect(await use()).not.toContain("Add sample content to try things with");
});
