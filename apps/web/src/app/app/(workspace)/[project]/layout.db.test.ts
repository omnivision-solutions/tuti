import { expect, test } from "vitest";

import { actAs, addMember, createProject, signUp } from "@/test/helpers";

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
