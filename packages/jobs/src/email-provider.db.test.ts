import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { assertProjectEmailSettings } from "@tuti/shared";
import { startSesFake } from "@tuti/testkit/ses";
import { afterAll, afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";

import { dropEmailDomain } from "./email-domains";
import { emailProvider } from "./email-provider";

/** The providers' contract (docs/plan.md, Email providers), each against its fake: Amazon SES's tenants by domain (EP4). */

const DOMAIN = "tuti.email";
const ses = await startSesFake();
afterAll(() => ses.close());

/** The longest configuration set a server may start with today: tenants are named after it. */
function longestConfigurationSet() {
  for (let length = 64; length > 0; length--) {
    vi.stubEnv("SES_CONFIGURATION_SET", "c".repeat(length));
    try {
      assertProjectEmailSettings();
      return "c".repeat(length);
    } catch {
      continue;
    }
  }
  throw new Error("No configuration set is allowed");
}

let set: string;
beforeEach(() => {
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", DOMAIN);
  for (const [name, value] of Object.entries(ses.env)) {
    vi.stubEnv(name, value);
  }
  set = longestConfigurationSet();
});
afterEach(() => vi.unstubAllEnvs());

const arn = (resource: string) => `arn:aws:ses:us-east-1:000000000000:${resource}`;
const project = () => prisma.project.create({ data: { slug: `p-${randomUUID().slice(0, 8)}`, name: "Acme" } });

test("SES: the default address under one shared tenant, a project's own domain under its own, each suppressing bounces only, at the longest configuration set", async () => {
  const [acme, globex] = await Promise.all([project(), project()]);
  const own = `${acme.slug}.example.com`;

  const shared = (await emailProvider().sending(acme.id, DOMAIN)).headers;
  expect((await emailProvider().sending(globex.id, DOMAIN)).headers["X-SES-TENANT"]).toBe(shared["X-SES-TENANT"]);
  const mine = (await emailProvider().sending(acme.id, DOMAIN, own, "reply")).headers;
  // Each project's mail still names it, for its own counts and pause rules.
  expect(mine).toEqual({ "X-SES-TENANT": `${set}_${acme.id}`, "X-SES-CONFIGURATION-SET": set, "X-SES-MESSAGE-TAGS": `project=${acme.id}, email=reply` });
  expect(mine["X-SES-TENANT"]).toHaveLength(64);
  expect(shared["X-SES-TENANT"]!.length).toBeLessThanOrEqual(64);

  // Tuti keeps complaints itself, per project: the tenants' own lists hold hard bounces alone.
  const bouncesOnly = { SuppressedReasons: ["BOUNCE"], SuppressionScope: "TENANT" };
  expect(ses.tenants.get(shared["X-SES-TENANT"]!)).toEqual({ suppression: bouncesOnly, resources: new Set([arn(`identity/${DOMAIN}`), arn(`configuration-set/${set}`)]) });
  expect(ses.tenants.get(mine["X-SES-TENANT"]!)).toEqual({ suppression: bouncesOnly, resources: new Set([arn(`identity/${own}`), arn(`configuration-set/${set}`)]) });
});

test("SES: mail switching between the shared tenant and the project's own sets each up once", async () => {
  const acme = await project();
  const own = `${acme.slug}.example.com`;
  await emailProvider().sending(acme.id, DOMAIN, own);
  await emailProvider().sending(acme.id, DOMAIN);
  const calls = ses.calls.length;
  // Replies from its own domain, and inbox-off answers from the default address, in turn.
  expect((await emailProvider().sending(acme.id, DOMAIN, own)).headers["X-SES-TENANT"]).toBe(`${set}_${acme.id}`);
  expect((await emailProvider().sending(acme.id, DOMAIN)).headers["X-SES-TENANT"]).toBe(`${set}_shared`);
  expect(ses.calls).toHaveLength(calls);
});

test("SES: a tenant a release before made (suppressing complaints too) is never sent under, even after that release sets it up again", async () => {
  const acme = await project();
  const own = `${acme.slug}.example.com`;
  const earlier = `${set}-${acme.id}`;
  // As the release before sets a project up, before this one and while it runs beside it.
  const setUpEarlier = async () => {
    ses.tenants.set(earlier, {
      suppression: { SuppressedReasons: ["BOUNCE", "COMPLAINT"], SuppressionScope: "TENANT" },
      resources: new Set([arn(`identity/${DOMAIN}`), arn(`identity/${own}`), arn(`configuration-set/${set}`)]),
    });
    await prisma.project.update({ where: { id: acme.id }, data: { sesTenant: [earlier, arn(`identity/${DOMAIN}`), arn(`identity/${own}`)].join(" ") } });
  };
  const tenants = async () => [(await emailProvider().sending(acme.id, DOMAIN)).headers["X-SES-TENANT"], (await emailProvider().sending(acme.id, DOMAIN, own)).headers["X-SES-TENANT"]];

  await setUpEarlier();
  expect(await tenants()).toEqual([`${set}_shared`, `${set}_${acme.id}`]);
  await setUpEarlier();
  expect(await tenants()).toEqual([`${set}_shared`, `${set}_${acme.id}`]);
  for (const name of [`${set}_shared`, `${set}_${acme.id}`]) {
    expect(ses.tenants.get(name)!.suppression).toEqual({ SuppressedReasons: ["BOUNCE"], SuppressionScope: "TENANT" });
  }
});

test("SES: a domain still in the tenant a release before named is taken out of it when it's removed, and its identity deleted", async () => {
  const acme = await project();
  const own = `${acme.slug}.example.com`;
  const earlier = `${set}-${acme.id}`;
  await prisma.emailDomain.create({ data: { projectId: acme.id, domain: own, address: `support@${own}`, dkimTokens: [], verifiedAt: new Date() } });
  ses.identities.set(own, { tags: { "tuti-project": acme.id }, tokens: [], configurationSet: set, verified: true });
  ses.tenants.set(earlier, { suppression: { SuppressedReasons: ["BOUNCE", "COMPLAINT"], SuppressionScope: "TENANT" }, resources: new Set([arn(`identity/${own}`)]) });

  await dropEmailDomain(acme.id);
  expect(ses.identities.has(own)).toBe(false);
  expect(ses.tenants.get(earlier)!.resources).toEqual(new Set());
  expect(await prisma.emailDomain.findUnique({ where: { projectId: acme.id } })).toBeNull();
});

test("SES: removing a domain that fails to come off the earlier tenant leaves it sending under the project's own", async () => {
  const acme = await project();
  const own = `${acme.slug}.example.com`;
  const earlier = `${set}-${acme.id}`;
  await prisma.emailDomain.create({ data: { projectId: acme.id, domain: own, address: `support@${own}`, dkimTokens: [], verifiedAt: new Date() } });
  ses.identities.set(own, { tags: { "tuti-project": acme.id }, tokens: [], configurationSet: set, verified: true });
  ses.tenants.set(earlier, { suppression: { SuppressedReasons: ["BOUNCE", "COMPLAINT"], SuppressionScope: "TENANT" }, resources: new Set([arn(`identity/${own}`)]) });
  const mine = (await emailProvider().sending(acme.id, DOMAIN, own, "reply")).headers["X-SES-TENANT"]!;
  ses.respond = (path, body) => (path === "/v2/email/tenants/resources/delete" && body.TenantName === earlier ? 500 : undefined);
  onTestFinished(() => {
    ses.respond = undefined;
  });

  await expect(dropEmailDomain(acme.id)).rejects.toThrow();
  expect(ses.tenants.get(mine)!.resources).toContain(arn(`identity/${own}`));
  expect(await prisma.emailDomain.findUnique({ where: { projectId: acme.id } })).not.toBeNull();
});

test("SES: a removal that fails partway keeps the domain, and its next email puts it back on the project's own tenant", async () => {
  const acme = await project();
  const own = `${acme.slug}.example.com`;
  await prisma.emailDomain.create({ data: { projectId: acme.id, domain: own, address: `support@${own}`, dkimTokens: [], verifiedAt: new Date() } });
  ses.identities.set(own, { tags: { "tuti-project": acme.id }, tokens: [], configurationSet: set, verified: true });
  const mine = (await emailProvider().sending(acme.id, DOMAIN, own, "reply")).headers["X-SES-TENANT"]!;
  // Off the own tenant, then the identity's DELETE fails (the call to its path after that), and so would a re-association.
  let dissociated = false;
  ses.respond = (path, body) => {
    dissociated ||= path === "/v2/email/tenants/resources/delete" && body.TenantName === mine;
    return dissociated && (path === `/v2/email/identities/${own}` || path === "/v2/email/tenants/resources") ? 500 : undefined;
  };
  await expect(dropEmailDomain(acme.id)).rejects.toThrow();
  ses.respond = undefined;
  expect(await prisma.emailDomain.findUnique({ where: { projectId: acme.id } })).not.toBeNull();
  expect(ses.tenants.get(mine)!.resources).not.toContain(arn(`identity/${own}`));

  await emailProvider().sending(acme.id, DOMAIN, own, "reply");
  expect(ses.tenants.get(mine)!.resources).toContain(arn(`identity/${own}`));
});

test("SES: a removal that fails partway, and whose setup can't be forgotten either, still fails with SES's error", async () => {
  const acme = await project();
  const own = `${acme.slug}.example.com`;
  await prisma.emailDomain.create({ data: { projectId: acme.id, domain: own, address: `support@${own}`, dkimTokens: [], verifiedAt: new Date() } });
  ses.identities.set(own, { tags: { "tuti-project": acme.id }, tokens: [], configurationSet: set, verified: true });
  const mine = (await emailProvider().sending(acme.id, DOMAIN, own, "reply")).headers["X-SES-TENANT"]!;
  let dissociated = false;
  ses.respond = (path, body) => {
    dissociated ||= path === "/v2/email/tenants/resources/delete" && body.TenantName === mine;
    return dissociated && path === `/v2/email/identities/${own}` ? 500 : undefined;
  };
  // The reset of the setup (the removal's second transaction) fails too.
  const transaction = prisma.$transaction.bind(prisma);
  let transactions = 0;
  vi.spyOn(prisma, "$transaction").mockImplementation(((...args: Parameters<typeof transaction>) =>
    ++transactions === 2 ? Promise.reject(new Error("database blip")) : transaction(...args)) as never);
  onTestFinished(() => {
    ses.respond = undefined;
    vi.restoreAllMocks();
  });
  await expect(dropEmailDomain(acme.id)).rejects.toThrow(/SES .*identities.* failed with 500/);
});

test("SES: a removal whose transaction fails after SES forgot the domain keeps it, and its next email sets the tenant up again", async () => {
  const acme = await project();
  const own = `${acme.slug}.example.com`;
  await prisma.emailDomain.create({ data: { projectId: acme.id, domain: own, address: `support@${own}`, dkimTokens: [], verifiedAt: new Date() } });
  ses.identities.set(own, { tags: { "tuti-project": acme.id }, tokens: [], configurationSet: set, verified: true });
  const mine = (await emailProvider().sending(acme.id, DOMAIN, own, "reply")).headers["X-SES-TENANT"]!;
  // The transaction ends (as at its timeout) once SES has forgotten the domain.
  const transaction = prisma.$transaction.bind(prisma);
  vi.spyOn(prisma, "$transaction").mockImplementationOnce(((fn: (tx: unknown) => Promise<unknown>, options: unknown) =>
    transaction(
      (tx) =>
        fn(
          new Proxy(tx, {
            get: (target, key) =>
              key === "emailDomain"
                ? new Proxy(target.emailDomain, { get: (d, k) => (k === "deleteMany" ? () => Promise.reject(new Error("Transaction already closed")) : Reflect.get(d, k)) })
                : Reflect.get(target, key),
          }),
        ),
      options as never,
    )) as never);
  onTestFinished(() => {
    vi.restoreAllMocks();
  });

  await expect(dropEmailDomain(acme.id)).rejects.toThrow("Transaction already closed");
  expect(ses.identities.has(own)).toBe(false);
  expect(await prisma.emailDomain.findUnique({ where: { projectId: acme.id } })).not.toBeNull();
  expect((await prisma.project.findUniqueOrThrow({ where: { id: acme.id } })).sesTenant).toBeNull();
});

test("SES: a failed removal's reset of the tenant setup isn't undone by a setup that read the old lines", async () => {
  const acme = await project();
  const own = `${acme.slug}.example.com`;
  await prisma.emailDomain.create({ data: { projectId: acme.id, domain: own, address: `support@${own}`, dkimTokens: [], verifiedAt: new Date() } });
  ses.identities.set(own, { tags: { "tuti-project": acme.id }, tokens: [], configurationSet: set, verified: true });
  const mine = (await emailProvider().sending(acme.id, DOMAIN, own, "reply")).headers["X-SES-TENANT"]!;
  // While the removal holds the project's lock, a default-address email's setup (the shared tenant's) starts and waits
  // for it; once the removal's transaction fails, the setup reads the lines, own one included, and is held at creating the
  // shared tenant until the removal's reset has been issued.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let reached!: () => void;
  const setupRead = new Promise<void>((resolve) => (reached = resolve));
  let dissociated = false;
  let shared: Promise<unknown> | undefined;
  ses.respond = async (path, body) => {
    dissociated ||= path === "/v2/email/tenants/resources/delete" && body.TenantName === mine;
    if (dissociated && path === `/v2/email/identities/${own}`) {
      shared ??= emailProvider().sending(acme.id, DOMAIN);
      return 500;
    }
    if (path === "/v2/email/tenants" && body.TenantName !== mine) {
      reached();
      await held;
    }
  };
  let removalFailed = false;
  const transaction = prisma.$transaction.bind(prisma);
  const update = prisma.project.update.bind(prisma.project);
  // The reset, issued only once the setup has read the lines, either way the code may take it: a transaction of its own
  // (then the setup is let go and the reset waits for its lock), or a plain update (let go once it's done).
  vi.spyOn(prisma, "$transaction").mockImplementation(((...args: Parameters<typeof transaction>) => {
    if (removalFailed) {
      return setupRead.then(() => {
        release();
        return transaction(...args);
      });
    }
    const started = transaction(...args);
    void started.catch(() => (removalFailed = true));
    return started;
  }) as never);
  vi.spyOn(prisma.project, "update").mockImplementation((async (...args: Parameters<typeof update>) => {
    if (!removalFailed) {
      return update(...args);
    }
    await setupRead;
    const done = await update(...args);
    release();
    return done;
  }) as never);
  onTestFinished(() => {
    ses.respond = undefined;
    vi.restoreAllMocks();
  });

  await expect(dropEmailDomain(acme.id)).rejects.toThrow();
  await shared;
  expect((await prisma.project.findUniqueOrThrow({ where: { id: acme.id } })).sesTenant ?? "").not.toContain(`${mine} `);
});
