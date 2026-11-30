import { prisma } from "@tuti/db";
import { expect, test } from "vitest";

import { actAs, createProject, signUp } from "@/test/helpers";

import AppHome from "./page";
import AppLayout from "./layout";

const shell = () => AppLayout({ children: null } as LayoutProps<"/app">);

/**
 * /app's shell and its first page read through the router (account.shell, account.projects): signed in to the app, the
 * shell; signed out, the sign-in page. A single sign-on identity's account is a placeholder only its project's portal
 * knows (packages/jobs/src/project-users.ts makes a new user for each), which the router refuses the app: not found.
 */
test("/app is the app account's: signed out, the sign-in page; an account a single sign-on identity holds, not found", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  actAs(owner);
  await expect(shell()).resolves.toBeTruthy();
  // With a project, /app goes on to it.
  await expect(AppHome()).rejects.toMatchObject({ digest: expect.stringMatching(new RegExp(`^NEXT_REDIRECT;replace;/app/${project.slug};`)) });
  actAs(null);
  for (const page of [shell, AppHome]) {
    await expect(page()).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/app\/auth\/sign-in;/) });
  }
  const sso = await signUp("SSO reader");
  await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: `ext-${sso.id}`, userId: sso.id } });
  actAs(sso);
  for (const page of [shell, AppHome]) {
    await expect(page()).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  }
});
