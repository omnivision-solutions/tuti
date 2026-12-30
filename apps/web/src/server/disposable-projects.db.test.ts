import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { DISPOSABLE_REFUSED } from "@tuti/shared/disposable-emails";
import { configFile } from "@tuti/testkit";
import { expect, test, vi } from "vitest";

import { callerAs, signUp } from "@/test/helpers";

test("with blockProjects, an account with a disposable address can't create a project; others can", async () => {
  const throwaway = await callerAs(await signUp("Throwaway", `e2e-${randomUUID()}@mailinator.com`));
  const slug = () => `throwaway-${randomUUID().slice(0, 8)}`;
  await throwaway.projects.create({ name: "Allowed", slug: slug() });

  vi.stubEnv("TUTI_CONFIG", configFile({ disposableEmails: { blockProjects: true } }));
  const refused = slug();
  await expect(throwaway.projects.create({ name: "Throwaway", slug: refused })).rejects.toMatchObject({ code: "CONFLICT", message: DISPOSABLE_REFUSED });
  expect(await prisma.project.count({ where: { slug: refused } })).toBe(0);
  await (await callerAs(await signUp("Owner"))).projects.create({ name: "Real", slug: slug() });
});
