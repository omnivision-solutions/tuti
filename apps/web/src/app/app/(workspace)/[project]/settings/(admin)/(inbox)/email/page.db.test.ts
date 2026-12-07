import { afterEach, expect, test, vi } from "vitest";

import { actAs, addMember, createProject, signUp } from "@/test/helpers";

import EmailSettingsPage from "./page";

afterEach(() => vi.unstubAllEnvs());

test("Inbox › Email is owners' and admins', and there only where the server receives email: elsewhere not found, even to an owner", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const open = () => EmailSettingsPage({ params: Promise.resolve({ project: project.slug }) } as never);
  actAs(owner);
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "tuti.email.example");
  await expect(open()).resolves.toBeTruthy();
  // A member can read the inbox's settings (support.get), but not this page.
  actAs(await addMember(project.id, "MEMBER"));
  await expect(open()).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  actAs(owner);
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "");
  await expect(open()).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
});
