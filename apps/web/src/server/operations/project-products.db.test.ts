import { prisma } from "@tuti/db";
import { expect, test } from "vitest";

import { call } from "@/test/call";
import { createProject, signUp } from "@/test/helpers";

import { getProject, updateProject } from "./more";

/** project.update's `products` (docs/plan.md ST8): the one write that switches a product, which `uses` never does. */

test("`products` switches a product off and back on, leaving the others as they are; a stale `uses` naming one that's off leaves it off", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const off = async () => (await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).productsOff.toSorted();

  expect((await call(updateProject, team, { products: { CHANGELOG: false, INBOX: false } })).products).toEqual({ INBOX: false, FEEDBACK: true, CHANGELOG: false, HELP_CENTER: true });
  expect(await off()).toEqual(["CHANGELOG", "INBOX"]);
  // Switching one off again, and one on, changes only those.
  await call(updateProject, team, { products: { CHANGELOG: false, INBOX: true } });
  expect(await off()).toEqual(["CHANGELOG"]);

  // A released client's stale picks, naming the changelog: stored, and it stays off.
  await call(updateProject, team, { uses: ["feedback", "docs", "changelog", "support"] });
  expect(await off()).toEqual(["CHANGELOG"]);
  expect((await call(getProject, team, {})).products.CHANGELOG).toBe(false);

  // A key sent as undefined (the app's superjson keeps it) changes nothing.
  await call(updateProject, team, { products: { INBOX: undefined } });
  expect(await off()).toEqual(["CHANGELOG"]);

  // On again.
  await call(updateProject, team, { products: { CHANGELOG: true } });
  expect(await off()).toEqual([]);
  expect((await call(getProject, team, {})).products).toEqual({ INBOX: true, FEEDBACK: true, CHANGELOG: true, HELP_CENTER: true });

  // Two teammates switching different products at once: both changes stay.
  await Promise.all((["INBOX", "FEEDBACK", "CHANGELOG", "HELP_CENTER"] as const).map((product) => call(updateProject, team, { products: { [product]: false } })));
  expect(await off()).toEqual(["CHANGELOG", "FEEDBACK", "HELP_CENTER", "INBOX"]);
});
