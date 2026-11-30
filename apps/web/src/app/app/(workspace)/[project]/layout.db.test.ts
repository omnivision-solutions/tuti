import { prisma } from "@tuti/db";
import { aiPaused } from "@tuti/jobs";
import { configFile } from "@tuti/testkit";
import { expect, onTestFinished, test, vi } from "vitest";

import { actAs, addMember, callerAs, createProject, signUp } from "@/test/helpers";

import ProjectLayout, { generateMetadata } from "./layout";

/** Every project page's frame reads through the router (project.shell): the team's only. */
test("a project's frame is its team's: the tab names the project; off the team, not found and no title; signed out, the sign-in page", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const params = Promise.resolve({ project: project.slug });
  const layout = () => ProjectLayout({ children: "page", params } as never);
  actAs(await addMember(project.id, "MEMBER"));
  await expect(layout()).resolves.toBeTruthy();
  expect(await generateMetadata({ params } as never)).toEqual({ title: { template: `%s · ${project.name}`, default: project.name } });
  actAs(await signUp("Outsider"));
  await expect(layout()).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  expect(await generateMetadata({ params } as never)).toEqual({});
  actAs(null);
  await expect(layout()).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/app\/auth\/sign-in;/) });
});

// project.shell is a query: what's paused is read, never the free credits a first look at the balance gives.
test("opening a project gives it no credits: a project not given its free ones yet isn't paused, and still has none", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ credits: { enabled: true, free: 100 } }));
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  actAs(owner);
  const params = Promise.resolve({ project: project.slug });
  await expect(ProjectLayout({ children: "page", params } as never)).resolves.toBeTruthy();
  expect(await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { freeCreditsGrantedAt: true } })).toEqual({ freeCreditsGrantedAt: null });
  expect(await prisma.creditGrant.count({ where: { projectId: project.id } })).toBe(0);
  const paused = async () => (await (await callerAs(owner)).project.shell({ project: project.slug })).paused;
  expect(await paused()).toBeNull();
  // Given them (the first check that may write) and spent: paused, and the frame says what.
  await aiPaused(project.id);
  await prisma.creditGrant.updateMany({ where: { projectId: project.id }, data: { remaining: 0 } });
  expect(await paused()).toMatch(/ are paused$/);
});
