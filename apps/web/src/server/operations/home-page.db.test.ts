import { prisma } from "@tuti/db";
import { beforeEach, expect, test } from "vitest";

import { addMember, callerAs, createProject, signUp, type TestUser } from "@/test/helpers";

/** A project's Home (home.page): an import's progress is the owners' and admins' only, as imports.get is. */

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeEach(async () => {
  owner = await signUp("Owner");
  project = await createProject(owner);
  // One that ended: Home shows its result for a few days after.
  await prisma.dataImport.create({ data: { projectId: project.id, source: "FEATUREBASE", startedById: owner.id, parts: ["contacts"], step: "contacts", state: "FAILED" } });
});

const home = async (who: TestUser) => (await callerAs(who)).home.page({ project: project.slug });

test("an owner's Home has the latest import; a member's has none", async () => {
  expect(await home(owner)).toMatchObject({ admin: true, imported: expect.objectContaining({ state: "failed" }) });
  expect(await home(await addMember(project.id, "MEMBER"))).toMatchObject({ admin: false, imported: null });
});
