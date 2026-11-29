import { expect, test } from "vitest";

import { actAs, callerAs, callerNow, createProject, signUp } from "@/test/helpers";

/** A collection's Settings (docs.collectionSettings): where it can move, and where a collection that's gone went. */
test("a collection's settings offer every other place but itself and the ones in it; renamed, its new slug; deleted, none", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const team = await callerAs(owner);
  await team.collections.create({ project: project.slug, name: "Billing" });
  await team.collections.create({ project: project.slug, name: "Invoices", parent: "billing" });
  await team.collections.create({ project: project.slug, name: "Account" });
  actAs(owner);
  const settings = async (slug: string) => (await callerNow()).docs.collectionSettings({ project: project.slug, slug });

  const billing = await settings("billing");
  expect(billing.moved).toBeNull();
  expect(billing.collection).toMatchObject({ slug: "billing", name: "Billing", parent: null, hasChildren: true });
  // Not itself, nor Invoices, which is in it.
  expect(billing.collection!.parents.map((c) => c.slug)).not.toContain("billing");
  expect(billing.collection!.parents.map((c) => c.slug)).not.toContain("invoices");
  expect(billing.collection!.parents.map((c) => c.slug)).toContain("account");
  expect((await settings("invoices")).collection).toMatchObject({ parent: "billing", hasChildren: false });

  // Renamed (its slug follows its name): the old slug says where it went.
  await team.collections.update({ project: project.slug, slug: "account", name: "Your account" });
  expect(await settings("account")).toEqual({ moved: { to: "your-account" }, collection: null });
  // Deleted: gone, nowhere to go.
  await team.collections.delete({ project: project.slug, slug: "invoices" });
  expect(await settings("invoices")).toEqual({ moved: { to: null }, collection: null });
});
