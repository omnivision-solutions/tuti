import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { emailDomainTestEmail, sendEmail } from "@tuti/email";
import { projectEmailDkimKey } from "@tuti/shared";
import { startPostShibaFake } from "@tuti/testkit/postshiba";
import { afterAll, afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";

import { emailProvider } from "./email-provider";
import { projectSender } from "./project-sender";

/** The providers' contract (docs/plan.md, Email providers): PostShiba (EP8) against its fake, its tenants by domain, sent through its API. */

const DOMAIN = "tuti.email";
const fake = await startPostShibaFake();
afterAll(() => fake.close());

beforeEach(async () => {
  for (const [name, value] of Object.entries(fake.env)) {
    vi.stubEnv(name, value);
  }
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", DOMAIN);
  // Each test starts with PostShiba holding nothing, as a new team, and Tuti having set nothing up.
  for (const map of [fake.tenants, fake.domains, fake.suppressed]) {
    map.clear();
  }
  fake.logins.length = 0;
  fake.calls.length = 0;
  fake.clusters.splice(1);
  fake.findable.clear();
  fake.findable.add(DOMAIN);
  await prisma.emailTenant.deleteMany();
  await prisma.emailProviderHour.deleteMany();
});
afterEach(() => vi.unstubAllEnvs());

const project = () => prisma.project.create({ data: { slug: `p-${randomUUID().slice(0, 8)}`, name: "Acme" } });
const tenantId = (slug: string) => [...fake.tenants.values()].find((tenant) => tenant.slug === slug)?.id;
const body = emailDomainTestEmail({ projectName: "Acme", address: `support@${DOMAIN}` });

test("PostShiba: an email from the default address goes out under the shared tenant, made with the server's own host and the login its API needs", async () => {
  const [acme, globex] = await Promise.all([project(), project()]);
  const kim = `e2e-kim-${acme.slug}@example.com`;
  const reply = await sendEmail({
    to: kim,
    from: `"Acme" <${acme.slug}@${DOMAIN}>`,
    replyTo: `${acme.slug}+0123abcd@${DOMAIN}`,
    messageId: `<reply-${acme.slug}@${DOMAIN}>`,
    headers: { "In-Reply-To": `<first-${acme.slug}@example.com>`, "Auto-Submitted": "auto-replied" },
    ...(await emailProvider().sending(acme.id, DOMAIN, null, "reply")),
    ...body,
  });

  const shared = tenantId("tuti-projects")!;
  // The host, on the shared tenant, signing with the server's key under `tuti`; one login for the tenant.
  expect([...fake.domains.values()]).toEqual([expect.objectContaining({ name: DOMAIN, tenantId: shared, key: expect.objectContaining({ selector: "tuti" }), verified: true })]);
  expect(fake.logins).toEqual([shared]);
  // The email's parts as Tuti composed them, its own Message-ID and headers among them, and the project in its unique args.
  const sent = fake.sent.find((email) => email.to.includes(kim))!;
  expect(sent).toMatchObject({
    tenant: "tuti-projects",
    from: `"Acme" <${acme.slug}@${DOMAIN}>`,
    replyTo: `${acme.slug}+0123abcd@${DOMAIN}`,
    subject: expect.any(String),
    uniqueArgs: { project: acme.id, email: "reply" },
    headers: { "Message-ID": `<reply-${acme.slug}@${DOMAIN}>`, "In-Reply-To": `<first-${acme.slug}@example.com>`, "Auto-Submitted": "auto-replied" },
  });
  expect(sent.html).toContain("Acme");
  // When it went out, in its unique args: PostShiba's events don't say it otherwise.
  expect(Number(sent.uniqueArgs.sent)).toBeGreaterThan(Date.now() - 60_000);
  // It goes out with Tuti's Message-ID, which the next reply names: PostShiba's own id isn't kept in its place.
  expect(reply).toBe(sent.messageId);
  expect(emailProvider().deliveredMessageId(reply)).toBeNull();

  // Another project's email shares the tenant, and nothing is set up again.
  const calls = fake.calls.length;
  await sendEmail({ to: `e2e-lee-${globex.slug}@example.com`, from: `${globex.slug}@${DOMAIN}`, ...(await emailProvider().sending(globex.id, DOMAIN)), ...body });
  expect(fake.calls.slice(calls)).toEqual(["POST /emails"]);
  expect(fake.sent.at(-1)).toMatchObject({ tenant: "tuti-projects", uniqueArgs: { project: globex.id } });
});

test("PostShiba: the server's host changed (SUPPORT_EMAIL_DOMAIN), the new one is added to the shared tenant and verified, without a second login", async () => {
  const acme = await project();
  await sendEmail({ to: `e2e-kim-${acme.slug}@example.com`, from: `${acme.slug}@${DOMAIN}`, ...(await emailProvider().sending(acme.id, DOMAIN)), ...body });
  const shared = tenantId("tuti-projects")!;
  const next = "mail.example.org";
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", next);
  fake.findable.add(next);
  await sendEmail({ to: `e2e-lee-${acme.slug}@example.com`, from: `${acme.slug}@${next}`, ...(await emailProvider().sending(acme.id, next)), ...body });
  expect([...fake.domains.values()].map((domain) => [domain.name, domain.tenantId, domain.verified])).toEqual([
    [DOMAIN, shared, true],
    [next, shared, true],
  ]);
  expect(fake.logins).toEqual([shared]);
  expect(fake.sent.at(-1)).toMatchObject({ tenant: "tuti-projects", from: `${acme.slug}@${next}` });
});

test("PostShiba: adding the server's host is one of the hourly calls: none left, it isn't added and the email waits", async () => {
  const acme = await project();
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  await prisma.emailProviderHour.createMany({ data: [0, 1].map((n) => ({ provider: "postshiba", hour: new Date(hour + n * 3_600_000), calls: 45 })) });
  await expect(emailProvider().sending(acme.id, DOMAIN)).rejects.toThrow(/added next hour/);
  expect(fake.domains.size).toBe(0);
});

test("PostShiba: a shared tenant and host made by hand are taken as they are, with a login of the server's own", async () => {
  const acme = await project();
  // As tuti.so's were made (2026-12-12): the tenant, and the host on it, verified.
  fake.tenants.set("HndTnt", { id: "HndTnt", slug: "tuti-projects", name: "Projects", suppressHardBounces: true, suspended: false });
  fake.domains.set("HndDom", { id: "HndDom", name: DOMAIN, tenantId: "HndTnt", verified: true });

  await sendEmail({ to: `e2e-kim-${acme.slug}@example.com`, from: `${acme.slug}@${DOMAIN}`, ...(await emailProvider().sending(acme.id, DOMAIN)), ...body });
  expect([...fake.tenants.keys()]).toEqual(["HndTnt"]);
  expect([...fake.domains.keys()]).toEqual(["HndDom"]);
  expect(fake.logins).toEqual(["HndTnt"]);
  expect(fake.sent.at(-1)!.tenant).toBe("tuti-projects");
});

test("PostShiba: the host's check is paced across processes: emails at once, and another process within the few minutes, ask PostShiba once", async () => {
  const acme = await project();
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const checks = () => fake.calls.filter((call) => call.endsWith("/verify")).length;
  fake.findable.clear();
  const results = await Promise.allSettled([1, 2, 3].map(() => emailProvider().sending(acme.id, DOMAIN)));
  expect(results.map((r) => r.status)).toEqual(["rejected", "rejected", "rejected"]);
  expect(checks()).toBe(1);
  // Another process (the worker beside the web app), a minute on: it doesn't ask again.
  vi.setSystemTime(Date.now() + 60_000);
  vi.resetModules();
  const other = (await import("./email-provider")).emailProvider;
  await expect(other().sending(acme.id, DOMAIN)).rejects.toThrow(`PostShiba hasn't verified ${DOMAIN} yet`);
  expect(checks()).toBe(1);
});

test("PostShiba: until it verifies the host, the default address's email fails and nothing is written down; it's checked every few minutes, from the hourly calls, and once it passes the next email goes", async () => {
  const acme = await project();
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);
  const checks = () => fake.calls.filter((call) => call.endsWith("/verify")).length;
  fake.findable.clear();
  await expect(emailProvider().sending(acme.id, DOMAIN)).rejects.toThrow(`PostShiba hasn't verified ${DOMAIN} yet`);
  expect(await prisma.emailTenant.count({ where: { NOT: { name: { endsWith: "#check" } } } })).toBe(0);
  expect(fake.logins).toEqual([]);
  expect(checks()).toBe(1);

  // The operator's records in, but PostShiba finds them only when asked to check, which it doesn't do on its own; the
  // emails waiting on it ask at most every few minutes...
  fake.findable.add(DOMAIN);
  later(4);
  await expect(emailProvider().sending(acme.id, DOMAIN)).rejects.toThrow(`PostShiba hasn't verified ${DOMAIN} yet`);
  expect(checks()).toBe(1);
  // ...and not once the hour's domain calls are spent (45 of PostShiba's 50 for steps and checks like this one).
  later(1);
  const hour = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
  await prisma.emailProviderHour.upsert({ where: { provider_hour: { provider: "postshiba", hour } }, create: { provider: "postshiba", hour, calls: 45 }, update: { calls: 45 } });
  await expect(emailProvider().sending(acme.id, DOMAIN)).rejects.toThrow(`PostShiba hasn't verified ${DOMAIN} yet`);
  expect(checks()).toBe(1);
  await prisma.emailProviderHour.deleteMany();
  await sendEmail({ to: `e2e-kim-${acme.slug}@example.com`, from: `${acme.slug}@${DOMAIN}`, ...(await emailProvider().sending(acme.id, DOMAIN)), ...body });
  expect(fake.calls).toContain(`POST /sending_domains/${[...fake.domains.keys()][0]}/verify`);
  expect(fake.sent.at(-1)!.tenant).toBe("tuti-projects");

  // A host PostShiba has on another tenant is named, never sent from under the wrong one.
  await prisma.emailTenant.deleteMany();
  fake.domains.values().next().value!.tenantId = "DefTnt";
  await expect(emailProvider().sending(acme.id, DOMAIN)).rejects.toThrow(`PostShiba has ${DOMAIN} on its tenant default: move it to tuti-projects`);
});

test("PostShiba: a project's own domain goes into its own tenant, made with it and its login, and its email goes out under that tenant", async () => {
  const acme = await project();
  const own = `${acme.slug}.example.com`;
  const domains = emailProvider().domains!;
  const key = { selector: "tuti", privateKey: projectEmailDkimKey()!.privateKey };
  fake.findable.add(own);
  expect(await domains.add(own, acme.id, key)).toEqual({ tokens: ["tuti"] });
  const mine = tenantId(`project-${acme.id}`)!;
  expect([...fake.domains.values()]).toEqual([expect.objectContaining({ name: own, tenantId: mine, key: expect.objectContaining({ selector: "tuti" }), verified: true })]);
  expect(fake.logins).toEqual([mine]);
  // Its project, from its tenant; its return path PostShiba's one name for it.
  expect(await domains.get(own)).toEqual({ verified: true, tokens: ["tuti"], projectId: acme.id, returnPath: `rp.${own}` });
  // The team has it already.
  expect(await domains.add(own, acme.id, key)).toBeNull();

  // A changelog email from it, as changelog-email.ts sends it: under the project's own tenant, its login made once.
  await prisma.emailDomain.create({ data: { projectId: acme.id, domain: own, address: `support@${own}`, dkimTokens: [], verifiedAt: new Date() } });
  const kim = `e2e-kim-${acme.slug}@example.com`;
  await sendEmail({ to: kim, ...body, ...(await projectSender(acme.id, "FEEDBACK")), headers: { "List-Unsubscribe": "<https://example.com/u>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } });
  expect(fake.sent.at(-1)).toMatchObject({
    tenant: `project-${acme.id}`,
    from: expect.stringContaining(`<updates@${own}>`),
    uniqueArgs: { project: acme.id },
    headers: expect.objectContaining({ "List-Unsubscribe": "<https://example.com/u>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }),
  });
  expect(fake.logins).toEqual([mine]);

  // A new key stops it sending till PostShiba checks it again, which a step asks for (it doesn't again on its own).
  await domains.setKey(own, key);
  expect(await domains.get(own)).toMatchObject({ verified: false });
  expect(await domains.get(own)).toMatchObject({ verified: false });
  expect(await domains.get(own, true)).toMatchObject({ verified: true });

  await domains.forget(acme.id, own);
  expect(await domains.get(own)).toBeNull();
});

test("PostShiba: a tenant's login is one of the API's hourly calls, made once per cluster: none left, it waits; another cluster gets its own", async () => {
  const acme = await project();
  const own = `${acme.slug}.example.com`;
  const key = { selector: "tuti", privateKey: projectEmailDkimKey()!.privateKey };
  const spent = async () => (await prisma.emailProviderHour.findMany()).reduce((sum, row) => sum + row.calls, 0);
  // This hour's spent (45 of PostShiba's 50 for steps, checks and logins): the first domain's tenant waits for its login.
  // The next hour's too, so a call made as the hour turns finds it spent as well.
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  await prisma.emailProviderHour.createMany({ data: [0, 1].map((n) => ({ provider: "postshiba", hour: new Date(hour + n * 3_600_000), calls: 45 })) });
  await expect(emailProvider().domains!.add(own, acme.id, key)).rejects.toThrow(`PostShiba's API calls for this hour are spent: the tenant project-${acme.id} gets its login next hour`);
  expect(fake.logins).toEqual([]);
  expect(fake.domains.size).toBe(0);
  // Room again: its login spends one call, and a second domain of the project's none.
  await prisma.emailProviderHour.deleteMany();
  await emailProvider().domains!.add(own, acme.id, key);
  expect(await spent()).toBe(1);
  await emailProvider().domains!.add(`mail.${own}`, acme.id, key);
  expect(await spent()).toBe(1);
  expect(fake.logins).toHaveLength(1);

  // The server moved to another of the team's clusters: each tenant gets a login there as it next sends.
  await sendEmail({ to: `e2e-kim-${acme.slug}@example.com`, from: `${acme.slug}@${DOMAIN}`, ...(await emailProvider().sending(acme.id, DOMAIN)), ...body });
  expect(fake.logins).toHaveLength(2);
  fake.clusters.push("OtherCl");
  vi.stubEnv("POSTSHIBA_CLUSTER_ID", "OtherCl");
  await sendEmail({ to: `e2e-kim-${acme.slug}@example.com`, from: `${acme.slug}@${DOMAIN}`, ...(await emailProvider().sending(acme.id, DOMAIN)), ...body });
  expect(fake.logins).toEqual([tenantId(`project-${acme.id}`), tenantId("tuti-projects"), tenantId("tuti-projects")]);
  expect(fake.calls.filter((call) => call.endsWith("/clusters/OtherCl/smtp_credentials"))).toHaveLength(1);
});

test.each([
  { refusal: "a 429 saying no wait", retryAfter: undefined },
  { refusal: "a 429 asking for a wait past ten seconds", retryAfter: 11 },
])("PostShiba: a send it refuses ($refusal) fails, naming its error, and isn't sent again by the client", async ({ retryAfter }) => {
  const acme = await project();
  const { send } = await emailProvider().sending(acme.id, DOMAIN);
  fake.respond = (method, path) => (path === "/emails" ? { status: 429, error: "throttled", retryAfter } : undefined);
  onTestFinished(() => {
    fake.respond = undefined;
  });
  const sends = fake.calls.filter((call) => call === "POST /emails").length;
  await expect(send!(Buffer.from(""), ["e2e-kim@example.com"], { from: `${acme.slug}@${DOMAIN}`, subject: "Hi", text: "Hi", html: "<p>Hi</p>", headers: {} })).rejects.toThrow(
    "PostShiba didn't send the email under tuti-projects: 429 throttled",
  );
  expect(fake.calls.filter((call) => call === "POST /emails").length - sends).toBe(1);
});

/**
 * PostShiba answering `POST /emails` in turn with a 429 for each of these `Retry-After`s (seconds; null: taken), then taking
 * them, on a clock that moves only as the test moves it: when each send reached it, from the first.
 */
const refusing = (waits: (number | null)[]) => {
  const at: number[] = [];
  fake.respond = (method, path) => {
    if (path !== "/emails") {
      return undefined;
    }
    at.push(Date.now());
    const wait = waits[at.length - 1];
    return typeof wait === "number" ? { status: 429, error: "rate_limited", retryAfter: wait } : undefined;
  };
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
  onTestFinished(() => {
    fake.respond = undefined;
    vi.useRealTimers();
  });
  return () => at.map((time) => time - at[0]!);
};
/**
 * Until PostShiba has had this many sends and, after a refusal, the send has read it and started its wait (its timer, the
 * only one on the faked clock), letting its answers through: never by the faked clock, which vi.waitFor moves.
 */
const reached = async (sends: () => number[], count: number) => {
  while (sends().length < count || vi.getTimerCount() === 0) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};
const hi = (slug: string) => ({ from: `${slug}@${DOMAIN}`, subject: "Hi", text: "Hi", html: "<p>Hi</p>", headers: {} });

test("PostShiba: a send refused with short Retry-Afters waits each out and goes again, delivered once", async () => {
  const acme = await project();
  const { send } = await emailProvider().sending(acme.id, DOMAIN);
  const delivered = fake.sent.length;
  const sends = refusing([2, 3]);
  const sent = send!(Buffer.from(""), ["e2e-kim@example.com"], hi(acme.slug));
  await reached(sends, 1);
  await vi.advanceTimersByTimeAsync(2_000);
  await reached(sends, 2);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(await sent).toBeTruthy();
  expect(sends()).toEqual([0, 2_000, 5_000]);
  expect(fake.sent.length - delivered).toBe(1);
});

test("PostShiba: a 429 asking for no wait, again and again, is waited a second each, so the send fails after ten", async () => {
  const acme = await project();
  const { send } = await emailProvider().sending(acme.id, DOMAIN);
  const sends = refusing(Array.from({ length: 20 }, () => 0));
  const sent = send!(Buffer.from(""), ["e2e-kim@example.com"], hi(acme.slug));
  const failed = expect(sent).rejects.toThrow("429 rate_limited");
  for (let tried = 1; tried <= 10; tried++) {
    await reached(sends, tried);
    await vi.advanceTimersByTimeAsync(1_000);
  }
  await failed;
  expect(sends()).toEqual(Array.from({ length: 11 }, (_, waited) => waited * 1_000));
});

test("PostShiba: Retry-Afters adding up past ten seconds fail the send: 6 s and 4 s waited out, the next 1 s not", async () => {
  const acme = await project();
  const { send } = await emailProvider().sending(acme.id, DOMAIN);
  const sends = refusing([6, 4, 1]);
  const sent = send!(Buffer.from(""), ["e2e-kim@example.com"], hi(acme.slug));
  const failed = expect(sent).rejects.toThrow("PostShiba didn't send the email under tuti-projects: 429 rate_limited");
  await reached(sends, 1);
  await vi.advanceTimersByTimeAsync(6_000);
  await reached(sends, 2);
  await vi.advanceTimersByTimeAsync(4_000);
  await failed;
  expect(sends()).toEqual([0, 6_000, 10_000]);
});

test("PostShiba: a sender's emails share the ten seconds: one waited 6 s, the next one's 5 s isn't waited, so a job's voters can't each wait", async () => {
  const acme = await project();
  const { send } = await emailProvider().sending(acme.id, DOMAIN);
  const sends = refusing([6, null, 5]);
  const first = send!(Buffer.from(""), ["e2e-kim@example.com"], hi(acme.slug));
  await reached(sends, 1);
  await vi.advanceTimersByTimeAsync(6_000);
  expect(await first).toBeTruthy();
  await expect(send!(Buffer.from(""), ["e2e-lee@example.com"], hi(acme.slug))).rejects.toThrow("429 rate_limited");
  expect(sends()).toEqual([0, 6_000, 6_000]);
});

test("PostShiba: a sender's emails at once share the ten seconds too: the first 429 read takes its 6 s before it's waited, so the other's 6 s isn't waited", async () => {
  const acme = await project();
  const { send } = await emailProvider().sending(acme.id, DOMAIN);
  const sends = refusing([6, 6, null]);
  // Whichever 429 is read first takes the six seconds: one send waits it out and goes, the other fails at once.
  const settled = Promise.allSettled([
    send!(Buffer.from(""), ["e2e-kim@example.com"], hi(acme.slug)),
    send!(Buffer.from(""), ["e2e-lee@example.com"], hi(acme.slug)),
  ]);
  await reached(sends, 2);
  await vi.advanceTimersByTimeAsync(6_000);
  const results = await settled;
  expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: expect.objectContaining({ message: expect.stringContaining("429 rate_limited") }) });
  expect(sends()).toEqual([0, 0, 6_000]);
});

test("PostShiba: the host stops being verified after it was written down, the send it refuses has the next email check it again", async () => {
  const acme = await project();
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10 * 60_000 });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const email = async () => sendEmail({ to: `e2e-kim-${acme.slug}@example.com`, from: `${acme.slug}@${DOMAIN}`, ...(await emailProvider().sending(acme.id, DOMAIN)), ...body });
  await email();
  const host = [...fake.domains.values()][0]!;
  // A DNS blip at PostShiba's own check: unverified, its records findable again, and it doesn't check on its own.
  host.verified = false;
  await expect(email()).rejects.toThrow("domain_unverified");
  vi.setSystemTime(Date.now() + 5 * 60_000);
  const calls = fake.calls.length;
  await email();
  expect(fake.calls.slice(calls)).toContain(`POST /sending_domains/${host.id}/verify`);
  expect(fake.sent.at(-1)!.tenant).toBe("tuti-projects");
  expect(fake.logins).toEqual([tenantId("tuti-projects")]);
});
