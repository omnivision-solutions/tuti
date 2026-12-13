import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { emailDomainTestEmail, sendEmail } from "@tuti/email";
import { assertProjectEmailSettings } from "@tuti/shared";
import { startSesFake } from "@tuti/testkit/ses";
import { afterAll, afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";

import { dropEmailDomain } from "./email-domains";
import { emailProvider } from "./email-provider";
import { projectSender } from "./project-sender";

/** The providers' contract (docs/plan.md, Email providers), each against its fake: Amazon SES's tenants by domain (EP4), sent through its API (EP13). */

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

/** What SES was given for one of a project's emails, handed to the provider as sendEmail hands it over. */
async function sent(projectId: string, own?: string, email?: "reply" | "other") {
  const { send } = await emailProvider().sending(projectId, DOMAIN, own, email);
  const id = await send!(Buffer.from(`From: <support@${own ?? DOMAIN}>\r\nTo: <e2e-kim@example.com>\r\nSubject: Hello\r\n\r\nHi\r\n`), ["e2e-kim@example.com"], parts(own));
  return ses.sent.find((email) => email.messageId === id)!;
}
/** The same email's parts, as sendEmail hands them over beside it. */
const parts = (own?: string) => ({ from: `support@${own ?? DOMAIN}`, subject: "Hello", text: "Hi", html: "<p>Hi</p>", headers: {} });
const tenantOf = async (projectId: string, own?: string, email?: "reply" | "other") => (await sent(projectId, own, email)).tenant!;

test("SES: the default address under one shared tenant, a project's own domain under its own, each suppressing bounces only, at the longest configuration set", async () => {
  const [acme, globex] = await Promise.all([project(), project()]);
  const own = `${acme.slug}.example.com`;

  const shared = await tenantOf(acme.id);
  expect(await tenantOf(globex.id)).toBe(shared);
  const mine = await tenantOf(acme.id, own, "reply");
  expect(mine).toBe(`${set}_${acme.id}`);
  expect(mine).toHaveLength(64);
  expect(shared.length).toBeLessThanOrEqual(64);

  // Tuti keeps complaints itself, per project: the tenants' own lists hold hard bounces alone.
  const bouncesOnly = { SuppressedReasons: ["BOUNCE"], SuppressionScope: "TENANT" };
  expect(ses.tenants.get(shared)).toEqual({ suppression: bouncesOnly, resources: new Set([arn(`identity/${DOMAIN}`), arn(`configuration-set/${set}`)]) });
  expect(ses.tenants.get(mine)).toEqual({ suppression: bouncesOnly, resources: new Set([arn(`identity/${own}`), arn(`configuration-set/${set}`)]) });
});

test("SES: a reply and a changelog email go out through SendEmail as composed, each under its tenant with its tags", async () => {
  const acme = await project();
  const own = `${acme.slug}.example.com`;
  await prisma.emailDomain.create({ data: { projectId: acme.id, domain: own, address: `support@${own}`, dkimTokens: [], verifiedAt: new Date() } });
  const kim = `e2e-kim-${acme.slug}@example.com`;
  const body = emailDomainTestEmail({ projectName: "Acme", address: `support@${DOMAIN}` });

  // A reply from the inbox, from the default address (as packages/jobs/src/conversations.ts sends it).
  const reply = await sendEmail({
    to: kim,
    from: `"Acme" <support@${DOMAIN}>`,
    messageId: `<reply-${acme.slug}@${DOMAIN}>`,
    headers: { "In-Reply-To": `<first-${acme.slug}@example.com>` },
    ...(await emailProvider().sending(acme.id, DOMAIN, null, "reply")),
    ...body,
  });
  // A changelog email: the project's sender, from its own domain, with its one-click unsubscribe (changelog-email.ts).
  const sender = await projectSender(acme.id, "FEEDBACK");
  const changelog = await sendEmail({
    to: kim,
    ...body,
    ...sender,
    headers: { "List-Unsubscribe": "<https://example.com/unsubscribe>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  });

  const [first, second] = ses.sent.filter((email) => email.to.includes(kim));
  expect(first).toMatchObject({ messageId: reply, to: [kim], tenant: `${set}_shared`, configurationSet: set, tags: { project: acme.id, email: "reply" } });
  expect(second).toMatchObject({ messageId: changelog, to: [kim], tenant: `${set}_${acme.id}`, configurationSet: set });
  expect(second!.tags).toEqual({ project: acme.id });
  // The message as Tuti composed it: its own Message-ID and headers, which SES keeps.
  expect(first!.raw).toMatch(new RegExp(`^Message-ID: <reply-${acme.slug}@${DOMAIN}>\r$`, "m"));
  expect(first!.raw).toMatch(new RegExp(`^In-Reply-To: <first-${acme.slug}@example.com>\r$`, "m"));
  expect(second!.raw).toMatch(new RegExp(`^From: Acme <updates@${own}>\r$`, "m"));
  expect(second!.raw).toMatch(/^List-Unsubscribe-Post: List-Unsubscribe=One-Click\r$/m);
});

test("SES: a tenant SES doesn't have refuses the email, and the send fails saying so", async () => {
  const acme = await project();
  await tenantOf(acme.id);
  // SES lost the tenant after it was set up (deleted by hand, another account): the setup kept on the project isn't redone.
  ses.tenants.delete(`${set}_shared`);
  const sends = ses.sent.length;
  await expect(
    sendEmail({ to: `e2e-kim-${acme.slug}@example.com`, from: `support@${DOMAIN}`, ...(await emailProvider().sending(acme.id, DOMAIN)), ...emailDomainTestEmail({ projectName: "Acme", address: `support@${DOMAIN}` }) }),
  ).rejects.toThrow(`SES didn't send the email under ${set}_shared: it has no such tenant`);
  expect(ses.sent).toHaveLength(sends);
});

test("SES: a send SES fails (5xx) isn't sent again by the client, since SES may have taken it; one it throttled (429) is", async () => {
  const acme = await project();
  const { send } = await emailProvider().sending(acme.id, DOMAIN);
  const raw = Buffer.from(`From: <support@${DOMAIN}>\r\nTo: <e2e-kim@example.com>\r\nSubject: Hello\r\n\r\nHi\r\n`);
  const sends = () => ses.calls.filter((call) => call === "POST /v2/email/outbound-emails").length;
  let answers: number[] = [];
  ses.respond = (path) => (path === "/v2/email/outbound-emails" ? answers.shift() : undefined);
  onTestFinished(() => {
    ses.respond = undefined;
  });

  answers = [500];
  const before = sends();
  await expect(send!(raw, ["e2e-kim@example.com"], parts())).rejects.toThrow(/SES didn.t send the email/);
  expect(sends() - before).toBe(1);

  answers = [429];
  const id = await send!(raw, ["e2e-kim@example.com"], parts());
  expect(sends() - before).toBe(3);
  expect(ses.sent.at(-1)!.messageId).toBe(id);
});

test("SES: the Message-ID kept from SES's answer is the one its events name, with the email's tags", async () => {
  const acme = await project();
  const answer = await sendEmail({
    to: `e2e-kim-${acme.slug}@example.com`,
    from: `support@${DOMAIN}`,
    ...(await emailProvider().sending(acme.id, DOMAIN, null, "reply")),
    ...emailDomainTestEmail({ projectName: "Acme", address: `support@${DOMAIN}` }),
  });
  const delivered = emailProvider().deliveredMessageId(answer);
  expect(delivered).toBe(`<${answer}@email.amazonses.com>`);

  // SES's event for it, as SNS posts it: its id and the tags it was sent with.
  const email = ses.sent.find((sent) => sent.messageId === answer)!;
  const tags = Object.fromEntries(Object.entries(email.tags).map(([name, value]) => [name, [value]]));
  const read = await emailProvider().events!(JSON.stringify(ses.sns("Notification", JSON.stringify({ eventType: "Delivery", mail: { messageId: answer, timestamp: new Date().toISOString(), tags } }))), new Headers());
  expect(read).toMatchObject({ events: [{ type: "delivered", messageIds: expect.arrayContaining([delivered]), projectId: acme.id, reply: true }] });
});

test("SES: mail switching between the shared tenant and the project's own sets each up once", async () => {
  const acme = await project();
  const own = `${acme.slug}.example.com`;
  await emailProvider().sending(acme.id, DOMAIN, own);
  await emailProvider().sending(acme.id, DOMAIN);
  const calls = ses.calls.length;
  // Replies from its own domain, and inbox-off answers from the default address, in turn: each sent, nothing set up again.
  expect(await tenantOf(acme.id, own)).toBe(`${set}_${acme.id}`);
  expect(await tenantOf(acme.id)).toBe(`${set}_shared`);
  expect(ses.calls.slice(calls)).toEqual(["POST /v2/email/outbound-emails", "POST /v2/email/outbound-emails"]);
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
  const tenants = async () => [await tenantOf(acme.id), await tenantOf(acme.id, own)];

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
  const mine = await tenantOf(acme.id, own, "reply");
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
  const mine = await tenantOf(acme.id, own, "reply");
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
  const mine = await tenantOf(acme.id, own, "reply");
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
  const mine = await tenantOf(acme.id, own, "reply");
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
  const mine = await tenantOf(acme.id, own, "reply");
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
