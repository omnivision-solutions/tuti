import { fileKey, imageKey, originalKey } from "@tuti/content/media";
import { Prisma, prisma } from "@tuti/db";
import { handlers } from "@tuti/jobs";
import { configFile, FAKE_CLOUDFLARE_ZONE, type S3Fake, startCloudflareFake, startS3Fake, startSlackFake, startStripeFake, type StripeFake } from "@tuti/testkit";
import { startSesFake } from "@tuti/testkit/ses";
import { ses } from "@tuti/shared/ses";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

import { sealSlackToken } from "@/lib/slack";
import { call } from "@/test/call";
import { addMember, createProject, signUp } from "@/test/helpers";

import { createCustomHostname } from "./cloudflare";
import { deleteProject } from "./operations/more";
import { revokeDeletedProjectSlack } from "./operations/slack";
import { removeTeamMember } from "./operations/team";

let s3: S3Fake;
let stripe: StripeFake;
const quiet = { info: () => {}, warn: () => {} };

beforeAll(async () => {
  [s3, stripe] = await Promise.all([startS3Fake(), startStripeFake()]);
  for (const [name, value] of Object.entries({ ...s3.env, ...stripe.env })) {
    vi.stubEnv(name, value);
  }
});
afterAll(() => Promise.all([s3.close(), stripe.close()]));

async function ownedProject() {
  const owner = await signUp();
  const project = await createProject(owner);
  return { owner, project, as: { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id } };
}

/** A live subscription in the Stripe fake, recorded on the project as its plan. */
async function onPlan(projectId: string) {
  const id = `sub_${crypto.randomUUID()}`;
  const now = Math.floor(Date.now() / 1000);
  stripe.subscriptions.set(id, {
    id,
    object: "subscription",
    customer: "cus_delete",
    status: "active",
    metadata: { projectId },
    description: null,
    cancel_at_period_end: false,
    cancel_at: null,
    created: now,
    ended_at: null,
    items: { data: [{ id: `si_${id}`, price: { id: "price_pro_monthly" }, current_period_start: now, current_period_end: now + 2_592_000 }] },
  });
  await prisma.project.update({ where: { id: projectId }, data: { plan: "pro", planStatus: "active", stripeSubscriptionId: id } });
  return id;
}

const file = { body: Buffer.from("x"), contentType: "application/octet-stream" };
/** Every row in a table with a projectId column that's this project's. */
async function rowsOf(projectId: string) {
  const tables = await prisma.$queryRaw<{ name: string }[]>`SELECT table_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'projectId'`;
  const counts = await Promise.all(tables.map(async ({ name }) => [name, Number((await prisma.$queryRawUnsafe<[{ n: bigint }]>(`SELECT count(*) AS n FROM "${name}" WHERE "projectId" = $1`, projectId))[0].n)] as const));
  return Object.fromEntries(counts.filter(([, n]) => n > 0));
}

test("a wrong name, or Stripe failing to end the plan, deletes nothing; a plan Stripe already ended doesn't stop it", async () => {
  const { project, as } = await ownedProject();
  await expect(call(deleteProject, as, { name: "Not it" })).rejects.toMatchObject({ status: 400, message: "Type the project's name as it is" });
  await prisma.project.update({ where: { id: project.id }, data: { stripeSubscriptionId: "sub_stripe_doesnt_know" } });
  await expect(call(deleteProject, as, { name: project.name })).rejects.toMatchObject({ status: 502 });
  expect(await prisma.project.count({ where: { id: project.id } })).toBe(1);
  expect(await prisma.deletedProject.count({ where: { id: project.id } })).toBe(0);

  const subscription = await onPlan(project.id);
  stripe.update(subscription, { status: "canceled" });
  await call(deleteProject, as, { name: project.name });
  expect(await prisma.project.count({ where: { id: project.id } })).toBe(0);
});

test("deleting ends the plan and license, and the sweep leaves none of the project's data or files, late ones included, for a day", async () => {
  const { owner, project, as } = await ownedProject();
  const subscription = await onPlan(project.id);
  const license = await prisma.planLicense.create({ data: { source: "manual", externalKey: crypto.randomUUID(), plan: "pro", userId: owner.id, projectId: project.id, assignedAt: new Date() } });
  // An image (its sizes), a file, an upload still on its way, and the owner's avatar among them; a sent attachment.
  const [image, attachment, uploading] = await Promise.all(
    [{ status: "READY" as const, width: 1000 }, { status: "READY" as const, filename: "notes.pdf" }, {}].map((data) =>
      prisma.media.create({ data: { projectId: project.id, uploaderId: owner.id, size: 1, ...data } }),
    ),
  );
  await prisma.user.update({ where: { id: owner.id }, data: { imageId: image!.id, image: imageKey(image!.id, 480) } });
  await prisma.conversation.create({ data: { projectId: project.id, number: 1, subject: "Hi", origin: "EMAIL", email: "e2e-sender@example.com" } });
  const sent = `attachments/${project.id}/sent`;
  await prisma.conversationAttachment.create({ data: { projectId: project.id, key: sent, filename: "a.txt", contentType: "text/plain", size: 1 } });
  await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 1, title: "Kept?", body: "" } });
  const stored = [originalKey(image!.id), imageKey(image!.id, 480), imageKey(image!.id, 1000), fileKey(attachment!.id), sent];
  // Another project's files stay.
  const other = await ownedProject();
  const theirs = [`attachments/${other.project.id}/theirs`, originalKey(`${other.project.id}-media`)];
  for (const key of [...stored, ...theirs]) {
    s3.objects.set(key, file);
  }

  await call(deleteProject, as, { name: project.name });
  expect(stripe.subscriptions.get(subscription)!.status).toBe("canceled");
  expect(await prisma.planLicense.findUniqueOrThrow({ where: { id: license.id } })).toMatchObject({ projectId: null, assignedAt: null });
  expect(await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).toMatchObject({ imageId: null, image: null });
  expect(await rowsOf(project.id)).toEqual({});
  expect(await prisma.project.count({ where: { id: project.id } })).toBe(0);

  await handlers.sweepDeletedProjects({}, quiet);
  const left = () => [...s3.objects.keys()].filter((key) => [...stored, originalKey(uploading!.id)].includes(key) || key.includes(project.id));
  expect(left()).toEqual([]);
  // The upload on its way lands after the first sweep.
  s3.objects.set(originalKey(uploading!.id), file);
  await handlers.sweepDeletedProjects({}, quiet);
  expect(left()).toEqual([]);
  expect(theirs.every((key) => s3.objects.has(key))).toBe(true);

  // A day on, the last sweep forgets it.
  await prisma.deletedProject.update({ where: { id: project.id }, data: { deletedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) } });
  await handlers.sweepDeletedProjects({}, quiet);
  expect(await prisma.deletedProject.count({ where: { id: project.id } })).toBe(0);
});

test("a project with no files is still swept: what an import stores under its prefix after it went goes, kept for the next run past the day while storage refuses to delete it", async () => {
  const { project, as } = await ownedProject();
  await call(deleteProject, as, { name: project.name });
  expect(await prisma.deletedProject.findUniqueOrThrow({ where: { id: project.id } })).toMatchObject({ keys: [] });
  const imported = `attachments/${project.id}/imported`;
  s3.objects.set(imported, file);
  // Refused in the batch delete's answer (a 200 naming the key), on the day's last run.
  s3.failDeletes.add(imported);
  await prisma.deletedProject.update({ where: { id: project.id }, data: { deletedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) } });
  expect(await handlers.sweepDeletedProjects({}, quiet)).toMatchObject({ failed: 1 });
  expect(await prisma.deletedProject.count({ where: { id: project.id } })).toBe(1);
  s3.failDeletes.delete(imported);
  await handlers.sweepDeletedProjects({}, quiet);
  expect(s3.objects.has(imported)).toBe(false);
  expect(await prisma.deletedProject.count({ where: { id: project.id } })).toBe(0);
});

/** Waits until `count` statements like `query` wait on a lock the test holds, so the order below is the one tested. */
async function untilWaiting(query: string, count = 1) {
  for (let tries = 0; tries < 200; tries++) {
    const [{ waiting }] = await prisma.$queryRaw<[{ waiting: bigint }]>`
      SELECT count(*) AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE ${query}`;
    if (Number(waiting) >= count) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Nothing waited on ${query}`);
}

/** Holds `lock` in a transaction while `start` runs and waits on it, then runs `meanwhile` before letting go. */
async function racing<T>(lock: () => Prisma.Sql, query: string, start: () => Promise<T>, meanwhile: (tx: Prisma.TransactionClient) => Promise<unknown> = async () => {}, waiters = 1) {
  let started!: Promise<PromiseSettledResult<T>>;
  await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw(lock());
      started = start().then((value) => ({ status: "fulfilled" as const, value }), (reason: unknown) => ({ status: "rejected" as const, reason }));
      await untilWaiting(query, waiters);
      await meanwhile(tx);
    },
    { timeout: 30_000 },
  );
  return started;
}

test("a license moved to another project while the delete waits for it stays there", async () => {
  const { owner, project, as } = await ownedProject();
  const other = await createProject(owner);
  const license = await prisma.planLicense.create({ data: { source: "manual", externalKey: crypto.randomUUID(), plan: "pro", userId: owner.id, projectId: project.id, assignedAt: new Date() } });
  const deleted = await racing(
    () => Prisma.sql`SELECT id FROM plan_license WHERE id = ${license.id} FOR UPDATE`,
    "%FROM plan_license%FOR UPDATE%",
    () => call(deleteProject, as, { name: project.name }),
    (tx) => tx.planLicense.update({ where: { id: license.id }, data: { projectId: other.id } }),
  );
  expect(deleted.status).toBe("fulfilled");
  expect(await prisma.planLicense.findUniqueOrThrow({ where: { id: license.id }, select: { projectId: true } })).toEqual({ projectId: other.id });
});

test("a delete that deadlocks with a teammate being taken off (their conversations held, waiting for the project) runs again", async () => {
  const { project, as } = await ownedProject();
  const member = await addMember(project.id, "MEMBER");
  const [, second] = await prisma.conversation.createManyAndReturn({
    data: [1, 2].map((number) => ({ projectId: project.id, number, subject: "Hi", origin: "EMAIL" as const, assigneeId: member.id })),
    select: { id: true },
  });
  let deleting!: Promise<unknown>;
  // The removal has the first conversation and waits on the second; the delete has the project and waits on the first.
  await racing(
    () => Prisma.sql`SELECT id FROM conversation WHERE id = ${second!.id} FOR NO KEY UPDATE`,
    "UPDATE%conversation%",
    () => call(removeTeamMember, as, { memberId: member.memberId }),
    async () => {
      deleting = call(deleteProject, as, { name: project.name });
      deleting.catch(() => {});
      await untilWaiting("DELETE%project%");
    },
  );
  expect(await deleting).toEqual({});
  expect(await prisma.project.count({ where: { id: project.id } })).toBe(0);
});

test("two deletes at once both answer, and a plan paid for while one asks Stripe stops it, deleting nothing", async () => {
  const { project, as } = await ownedProject();
  await onPlan(project.id);
  // Both waiting: one on the project's row, the other on the Slack lock taken before it.
  const both = await racing(
    () => Prisma.sql`SELECT id FROM project WHERE id = ${project.id} FOR UPDATE`,
    "SELECT %",
    () => Promise.all([call(deleteProject, as, { name: project.name }), call(deleteProject, as, { name: project.name })]),
    undefined,
    2,
  );
  expect(both.status).toBe("fulfilled");
  expect(await prisma.deletedProject.count({ where: { id: project.id } })).toBe(1);

  const paid = await ownedProject();
  const refused = await racing(
    () => Prisma.sql`SELECT id FROM project WHERE id = ${paid.project.id} FOR UPDATE`,
    "%FROM project WHERE id%FOR UPDATE%",
    () => call(deleteProject, paid.as, { name: paid.project.name }),
    (tx) => tx.project.update({ where: { id: paid.project.id }, data: { stripeSubscriptionId: "sub_paid_meanwhile" } }),
  );
  expect(refused).toMatchObject({ status: "rejected", reason: { status: 409 } });
  expect(await prisma.project.count({ where: { id: paid.project.id } })).toBe(1);
});

test("deleting lets go of the project's custom domain at Cloudflare, its email domains at SES and its Slack token", async () => {
  const [cloudflare, sesFake, slack] = await Promise.all([startCloudflareFake(), startSesFake(), startSlackFake()]);
  try {
    vi.stubEnv("TUTI_CONFIG", configFile({ customDomains: { target: "customers.example.net", cloudflareZoneId: FAKE_CLOUDFLARE_ZONE } }));
    for (const [name, value] of Object.entries({ ...cloudflare.env, ...sesFake.env, ...slack.env })) {
      vi.stubEnv(name, value);
    }
    const { project, as } = await ownedProject();
    const hostname = `help.${project.slug}.example.com`;
    const { id } = await createCustomHostname(hostname);
    await prisma.customDomain.create({ data: { projectId: project.id, hostname, verificationToken: "t", verifiedAt: new Date(), cloudflareId: id, certificate: "ACTIVE" } });
    const domain = `${project.slug}.example.com`;
    await ses()!.addDomain(domain, project.id);
    await prisma.emailDomain.create({ data: { projectId: project.id, domain, address: `help@${domain}`, dkimTokens: [] } });
    // And one added after it (EP3).
    const further = `${project.slug}.example.org`;
    await ses()!.addDomain(further, project.id);
    await prisma.projectEmailDomain.create({ data: { projectId: project.id, domain: further, address: `help@${further}`, token: "abcdefabcdefabcdefab" } });
    const exchange = await fetch(`${slack.env.SLACK_URL}/api/oauth.v2.access`, {
      method: "POST",
      body: new URLSearchParams({ client_id: slack.env.SLACK_CLIENT_ID, client_secret: slack.env.SLACK_CLIENT_SECRET, code: slack.code({ team: { id: `T-${project.id}`, name: "Acme" }, user: { id: "U-1" } }) }),
    });
    const { access_token: token } = (await exchange.json()) as { access_token: string };
    await prisma.slackInstallation.create({ data: { projectId: project.id, teamId: `T-${project.id}`, teamName: "Acme", botToken: sealSlackToken(token) } });

    await call(deleteProject, as, { name: project.name });
    expect(cloudflare.hostnames().filter((entry) => entry.hostname === hostname)).toEqual([]);
    expect(sesFake.identities.has(domain)).toBe(false);
    expect(sesFake.identities.has(further)).toBe(false);
    expect(slack.calls.filter((c) => c.method === "auth.revoke").map((c) => c.token)).toEqual([token]);
  } finally {
    await Promise.all([cloudflare.close(), sesFake.close(), slack.close()]);
  }
});

test("a deleted project's Slack token isn't revoked while another project holds its workspace (Slack may have handed it the same token)", async () => {
  const slack = await startSlackFake();
  try {
    for (const [name, value] of Object.entries(slack.env)) {
      vi.stubEnv(name, value);
    }
    const { project } = await ownedProject();
    const team = `T-${project.id}`;
    await prisma.slackInstallation.create({ data: { projectId: project.id, teamId: team, teamName: "Acme", botToken: sealSlackToken("xoxb-shared") } });
    await revokeDeletedProjectSlack(team, sealSlackToken("xoxb-shared"));
    expect(slack.calls.filter((c) => c.method === "auth.revoke")).toEqual([]);
  } finally {
    await slack.close();
  }
});
