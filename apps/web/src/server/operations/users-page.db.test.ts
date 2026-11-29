import { prisma } from "@tuti/db";
import { beforeEach, expect, test } from "vitest";

import { callerAs, createProject, signUp, type TestUser } from "@/test/helpers";

/** The Users page's read beside its lists (users.page): each view reads only what it shows. */

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeEach(async () => {
  owner = await signUp("Owner");
  project = await createProject(owner);
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE", userColumns: ["plan"] } });
  await (await callerAs(owner)).users.sync({ project: project.slug, users: [{ id: "u-1", properties: { plan: "pro", company: "Acme" } }] });
});

const page = async (view: "people" | "companies" | "subscribers") => (await callerAs(owner)).users.page({ project: project.slug, view });

test("People: its groups, Columns and every property; not Subscribers' note", async () => {
  const read = await page("people");
  expect(read).toMatchObject({ admin: true, groups: [], columns: ["plan"], properties: ["company", "plan"] });
  expect(read).not.toHaveProperty("notSending");
});

test("Subscribers: why its changelog isn't emailed to everyone; not People's groups, Columns or properties", async () => {
  const read = await page("subscribers");
  expect(read).toMatchObject({ admin: true, notSending: "Your portal is private, so its changelog is emailed only to subscribers who can read it." });
  expect(Object.keys(read).sort()).toEqual(["admin", "notSending", "propertyFormats"]);
});

test("Companies: only the properties' formats and who's looking", async () => {
  expect(Object.keys(await page("companies")).sort()).toEqual(["admin", "propertyFormats"]);
});
