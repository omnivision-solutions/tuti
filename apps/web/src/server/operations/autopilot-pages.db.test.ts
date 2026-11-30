import { prisma } from "@tuti/db";
import { creditsOn, type ModelFake, startModelFake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";

import { callerAs, createProject, signUp } from "@/test/helpers";
// The router, loaded with the file rather than inside the test's time (callerAs imports it on first use).
import "@/server/trpc/server";

let model: ModelFake;
beforeAll(async () => {
  model = await startModelFake();
});
afterAll(() => Promise.all([model.close(), model.embeddings.close()]));
afterEach(() => {
  vi.unstubAllEnvs();
});

// A GET writes nothing (docs/plan.md, "One way in"): a failed pull request's activity says whether its retry waits for
// credits without giving the project its free credits, as aiPaused does (the workspace layout gives them).
test("autopilot.activity says a retry waits for credits without giving a project its free credits", async () => {
  // AI on this server (the provider, its decision model and embeddings: fakes nothing asks here), with credits on.
  for (const [name, value] of Object.entries(model.env)) {
    vi.stubEnv(name, value);
  }
  vi.stubEnv("TUTI_CONFIG", creditsOn({ free: 100 }));
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const change = await prisma.codeChange.create({
    data: {
      projectId: project.id,
      repoId: 1,
      repo: "acme/app",
      number: 1,
      url: "https://github.com/acme/app/pull/1",
      title: "Add a dark theme",
      author: "octo",
      mergedAt: new Date(),
      state: "FAILED",
      retryAt: new Date(Date.now() + 60_000),
    },
  });
  const granted = async () => ({
    grants: await prisma.creditGrant.count({ where: { projectId: project.id } }),
    at: (await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { freeCreditsGrantedAt: true } })).freeCreditsGrantedAt,
  });
  const activity = async () => (await callerAs(owner)).autopilot.activity({ project: project.slug, id: change.id });

  const before = await activity();
  expect(before.retryAt).not.toBeNull();
  expect(before.retryWaits).toBe(false);
  expect(await granted()).toEqual({ grants: 0, at: null });

  // Given them once, and owing more than it has: the retry waits for credits.
  await prisma.project.update({ where: { id: project.id }, data: { freeCreditsGrantedAt: new Date(), aiCreditDebt: 5 } });
  expect((await activity()).retryWaits).toBe(true);
});
