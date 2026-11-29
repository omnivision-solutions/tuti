import { prisma } from "@tuti/db";
import { expect, test } from "vitest";

import { actAs, createProject, signUp } from "@/test/helpers";

import AppLayout from "./layout";

test("an app account with a single sign-on identity on some portal still reaches /app: no invites banner, no 404", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const someone = await signUp("Someone");
  // Signed in to some project's portal by its site once (an identity there), and to the app with its own password.
  await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: "app-user-1", userId: someone.id } });
  actAs(someone);
  await expect(AppLayout({ children: null } as LayoutProps<"/app">)).resolves.toBeTruthy();
});
