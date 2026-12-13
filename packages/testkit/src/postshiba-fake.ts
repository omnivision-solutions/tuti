import { createHmac, createPrivateKey, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import nodemailer from "nodemailer";

export type PostShibaFakeTenant = { id: string; slug: string; name: string; suppressHardBounces: boolean; suspended: boolean };
export type PostShibaFakeDomain = {
  id: string;
  name: string;
  tenantId: string;
  /** A key given (`dkim_manual`): its selector and PEM; else PostShiba's own records. */
  key?: { selector: string; pem: string };
  /** Whether its records were found at its last check: it may send. */
  verified: boolean;
};
/** An email `POST /emails` was given: its parts as sent, its tenant's slug, and the id PostShiba answered with. */
export type PostShibaFakeEmail = {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
  headers: Record<string, string>;
  attachments?: { filename: string; content_type: string; content: string }[];
  tenant: string;
  uniqueArgs: Record<string, string>;
  messageId: string;
  /** The bulk call it came in (`POST /emails/bulk`), by its reference. */
  reference?: string;
};

/** A bulk call PostShiba took: its reference, how many messages it had, those it won't send (a suppressed address), and when (ISO). */
export type PostShibaFakeBulk = { id: string; reference: string | null; tenant: string; total: number; failed: string[]; submittedAt: string };

/**
 * What `respond` may answer instead: a status and error (`retryable` and `retryAfter`, in seconds, as PostShiba sends them);
 * `accept`: the call is taken as usual first, and this answer sent in place of its own (an answer lost on the way back).
 */
export type PostShibaFakeAnswer = { status: number; error?: string; field?: string; retryable?: boolean; retryAfter?: number; accept?: boolean; body?: unknown };

export type PostShibaFake = {
  url: string;
  /** Env vars that make this fake the server's provider for projects' email (its settings, the server's DKIM key, and addresses on the host). */
  env: Record<string, string>;
  /** The TXT the operator publishes at `*.dkim.<SUPPORT_EMAIL_DOMAIN>` for `env`'s PROJECT_EMAIL_DKIM_KEY. */
  dkimRecord: string;
  /** Extra tenants by id (the team's default tenant, slug `default`, isn't listed, as in PostShiba's list). */
  tenants: Map<string, PostShibaFakeTenant>;
  /** SMTP logins made, by the tenant id each is for. */
  logins: string[];
  /** The team's clusters (`env`'s first): a login on any of them. */
  clusters: string[];
  /** Sending domains by id. A key given stops it sending until its check passes again; its check runs when it's added and when `verify` is called, never on its own. */
  domains: Map<string, PostShibaFakeDomain>;
  /** Domains whose records PostShiba finds when it checks them. */
  findable: Set<string>;
  /** Addresses suppressed, by tenant slug: a send to one is skipped (`suppressed` in its answer). */
  suppressed: Map<string, Set<string>>;
  /** The cluster's limits, as `GET /clusters/{id}` answers them. */
  cluster: { emails_per_hour: number; emails_per_day: number };
  /** Every call, as `<method> <path>`. */
  calls: string[];
  /** Every email sent, oldest first; each is then delivered to SMTP_HOST and SMTP_PORT as they are when it's sent (none set: kept here alone). */
  sent: PostShibaFakeEmail[];
  /**
   * Bulk calls taken, oldest first. `GET /emails/bulk` answers the newest 100, newest first, as PostShiba documents it;
   * its `reference` filter searches only those (PostShiba doesn't say it searches more).
   */
  bulk: PostShibaFakeBulk[];
  /** `GET /emails/bulk` ignores its `reference` filter. */
  ignoreReference: boolean;
  /** `GET /emails/bulk`'s `reference` filter finds nothing (a search that lags behind the list). */
  missReference: boolean;
  /** Addresses `POST /emails/bulk` refuses as malformed (422 `invalid` on that message's `to`), refusing the whole call. */
  invalid: Set<string>;
  /** Called with each call before it's answered (it may wait): what it returns is the answer instead (PostShibaFakeAnswer). */
  respond?: (method: string, path: string, body: Record<string, unknown>) => PostShibaFakeAnswer | void | Promise<PostShibaFakeAnswer | void>;
  /** A delivery webhook's request for these events, signed as PostShiba signs it (`secret`: another one's; `at`: its time, in seconds). */
  webhook(events: Record<string, unknown>[], options?: { secret?: string; at?: number }): { body: string; headers: Headers };
  /** Received messages' raw MIME, by `<inbox id>/<message id>` (`GET /inboxes/{inbox}/inbound_messages/{id}`); null: as a key not a team admin's sees it (no raw, still to be delivered). */
  received: Map<string, string | null>;
  /** Received messages whose webhook delivered or gave up, by how: answered with no raw and that `drain_status`. */
  drained: Map<string, "delivered" | "dead">;
  /**
   * The inbox webhook's request for a received message (its JSON format, which carries no raw MIME: that's kept in
   * `received`), signed with the inbox's secret as PostShiba signs it. `plusTag`: given apart from `to`, as PostShiba may.
   */
  inbound(
    message: { to: string; raw: string; plusTag?: string; auth?: { spf?: string; dkim?: string[]; dmarc?: string } },
    options?: { secret?: string; at?: number },
  ): { body: string; headers: Headers };
  close(): Promise<void>;
};

export const FAKE_POSTSHIBA_KEY = "fake-postshiba-key";
export const FAKE_POSTSHIBA_WEBHOOK_SECRET = "fake-postshiba-webhook-secret";
export const FAKE_POSTSHIBA_INBOUND_SECRET = "fake-postshiba-inbound-secret";
const INBOX = "FakeIn";
const TEAM = "FakeTm";
const CLUSTER = "FakeCl";

/**
 * A local stand-in for PostShiba's API (https://www.postshiba.com/llms.txt), the calls Tuti makes, answering as the
 * real one does: Bearer auth by key and one team; tenants by slug (a slug taken refused); SMTP logins on the cluster (a
 * password shown once); sending domains with a key of one's own (PEM) or PostShiba's records, checked when added and on
 * `verify` only, a new key stopping it sending till then; `POST /emails` under a tenant, refused as PostShiba does (an
 * unknown tenant 422, a tenant with no login on the cluster `cluster_not_ready`, a From on no verified domain of that
 * tenant `domain_unverified`), suppressed addresses skipped; the cluster's limits. Its `sandbox` flag is never used: the
 * real one sends anyway.
 */
export async function startPostShibaFake(): Promise<PostShibaFake> {
  const tenants = new Map<string, PostShibaFakeTenant>();
  const domains = new Map<string, PostShibaFakeDomain>();
  const findable = new Set<string>();
  const suppressed = new Map<string, Set<string>>();
  const logins: string[] = [];
  const calls: string[] = [];
  const sent: PostShibaFakeEmail[] = [];
  const bulk: PostShibaFakeBulk[] = [];
  const dkim = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const id = () => randomBytes(4).toString("base64url").replace(/[-_]/g, "x");
  const defaultTenant: PostShibaFakeTenant = { id: "DefTnt", slug: "default", name: "Default", suppressHardBounces: true, suspended: false };
  const tenantBy = (idOrSlug: unknown) =>
    idOrSlug === undefined || idOrSlug === "" ? defaultTenant : [defaultTenant, ...tenants.values()].find((t) => t.id === idOrSlug || t.slug === idOrSlug);
  const domainJson = (d: PostShibaFakeDomain) => ({
    id: d.id,
    name: d.name,
    tenant_id: d.tenantId,
    tenant: tenantBy(d.tenantId)?.slug,
    dkim_status: d.verified ? "verified" : "pending",
    return_path_status: "pending",
    sending_allowed: d.verified,
    dkim_selector: d.key?.selector ?? "ps1",
    dkim_manual: !!d.key,
    dkim_cname_host: `${d.key?.selector ?? "ps1"}._domainkey.${d.name}`,
    dkim_cname_target: d.key ? null : `${d.id}.customers.postshiba.test`,
    return_path_host: `rp.${d.name}`,
    return_path_target: "rp.postshiba.test",
    suspended: false,
  });

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", async () => {
      const address = new URL(req.url ?? "/", "http://fake");
      const path = address.pathname.replace(/^\/api\/v1/, "");
      const method = req.method ?? "GET";
      calls.push(`${method} ${path}`);
      const answer = (status: number, body: unknown = {}) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
      const refuse = (status: number, error: string, field?: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
        res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify({ error, ...(field && { field }), message: error, ...extra }));
      if (req.headers.authorization !== `Bearer ${fake.env.POSTSHIBA_API_KEY}`) {
        return refuse(401, "unauthorized");
      }
      let body: Record<string, unknown>;
      try {
        body = (chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}) as Record<string, unknown>;
      } catch {
        return refuse(400, "invalid", "body");
      }
      const instead = await fake.respond?.(method, path, body);
      // `body`: answered as it is, with that status (a garbled answer); else a refusal.
      const insteadAnswer = (given: PostShibaFakeAnswer) =>
        given.body !== undefined
          ? answer(given.status, given.body)
          : refuse(
          given.status,
          given.error ?? "internal_error",
          given.field,
          given.retryable === undefined ? {} : { retryable: given.retryable },
          given.retryAfter === undefined ? {} : { "retry-after": String(given.retryAfter) },
        );
      if (instead && !instead.accept) {
        return insteadAnswer(instead);
      }
      const receivedPath = /^\/inboxes\/([^/]+)\/inbound_messages\/([^/]+)$/.exec(path);
      if (receivedPath && method === "GET") {
        const key = `${receivedPath[1]}/${receivedPath[2]}`;
        const drained = fake.drained.get(key);
        return fake.received.has(key)
          ? answer(200, { id: receivedPath[2], inbox_id: receivedPath[1], raw: drained ? null : fake.received.get(key), drain_status: drained ?? "pending" })
          : refuse(404, "not_found");
      }
      const teamPath = /^\/teams\/([^/]+)(\/.*)$/.exec(path);
      if (teamPath && teamPath[1] !== TEAM) {
        return refuse(404, "team_mismatch");
      }
      const rest = teamPath?.[2];

      if (rest === "/tenants" && method === "GET") {
        return answer(200, [...tenants.values()].map(({ id, slug, name, suppressHardBounces, suspended }) => ({ id, slug, name, suspended, suppress_hard_bounces: suppressHardBounces })));
      }
      if (rest === "/tenants" && method === "POST") {
        const given = (body.tenant ?? {}) as { name?: string; slug?: string };
        const slug = given.slug ?? String(given.name).toLowerCase().replace(/[^a-z0-9]+/g, "-");
        if (!/^[a-z0-9-]+$/.test(slug) || tenantBy(slug)) {
          return refuse(422, "invalid", "slug");
        }
        const tenant = { id: id(), slug, name: String(given.name), suppressHardBounces: true, suspended: false };
        tenants.set(tenant.id, tenant);
        return answer(201, { id: tenant.id, slug, name: tenant.name, suspended: false, suppress_hard_bounces: true });
      }
      const loginPath = /^\/clusters\/([^/]+)\/smtp_credentials$/.exec(rest ?? "");
      if (loginPath && method === "POST") {
        if (!fake.clusters.includes(loginPath[1]!)) {
          return refuse(404, "not_found");
        }
        const tenant = tenantBy((body.smtp_credential as { tenant_id?: string } | undefined)?.tenant_id);
        if (!tenant) {
          return refuse(422, "invalid", "tenant_id");
        }
        logins.push(tenant.id);
        return answer(201, { id: id(), username: `smtp_${logins.length}`, password: randomUUID(), tenant_id: tenant.id, tenant: tenant.slug, cluster_id: loginPath[1] });
      }
      if (rest === "/sending_domains" && method === "GET") {
        return answer(200, [...domains.values()].map(domainJson));
      }
      if (rest === "/sending_domains" && method === "POST") {
        const given = (body.sending_domain ?? {}) as { name?: string; tenant_id?: string; dkim_selector?: string; dkim_manual?: boolean; dkim_private_key?: string };
        const tenant = tenantBy(given.tenant_id);
        if (!tenant) {
          return refuse(422, "invalid", "tenant_id");
        }
        const name = String(given.name);
        if ([...domains.values()].some((d) => d.name === name)) {
          return refuse(422, "invalid", "name");
        }
        const key = keyOf(given);
        if (key === "invalid") {
          return refuse(422, "invalid", "dkim_private_key");
        }
        // Its first check is queued with it, and passes where its records are found.
        const domain: PostShibaFakeDomain = { id: id(), name, tenantId: tenant.id, ...(key && { key }), verified: findable.has(name) };
        domains.set(domain.id, domain);
        return answer(201, domainJson(domain));
      }
      const domainPath = /^\/sending_domains\/([^/]+)(\/verify)?$/.exec(path);
      if (domainPath) {
        const domain = domains.get(domainPath[1]!);
        if (!domain) {
          return refuse(404, "not_found");
        }
        if (domainPath[2] && method === "POST") {
          domain.verified = findable.has(domain.name);
          return answer(200, domainJson(domain));
        }
        if (method === "GET") {
          return answer(200, domainJson(domain));
        }
        if (method === "PATCH") {
          const key = keyOf((body.sending_domain ?? {}) as Record<string, unknown>);
          if (!key || key === "invalid") {
            return refuse(422, "invalid", "dkim_private_key");
          }
          // As PostShiba: a new key stops it sending until it's verified again.
          Object.assign(domain, { key, verified: false });
          return answer(200, domainJson(domain));
        }
        if (method === "DELETE") {
          domains.delete(domain.id);
          return answer(200, domainJson(domain));
        }
      }
      if (path === `/clusters/${CLUSTER}` && method === "GET") {
        return answer(200, { id: CLUSTER, name: "fake", status: "active", ...fake.cluster, base_emails_per_hour: fake.cluster.emails_per_hour, base_emails_per_day: fake.cluster.emails_per_day });
      }
      if (path === "/emails/bulk" && method === "GET") {
        const reference = address.searchParams.get("reference");
        const found = bulk.slice(-100).reverse().filter((send) => reference === null || fake.ignoreReference || (!fake.missReference && send.reference === reference));
        return answer(
          200,
          found.map((send) => ({
            id: send.id,
            reference: send.reference,
            status: "completed",
            cluster_id: CLUSTER,
            total_messages: send.total,
            released_count: send.total - send.failed.length,
            failed_count: send.failed.length,
            submitted_at: send.submittedAt,
          })),
        );
      }
      if (path === "/emails/bulk" && method === "POST") {
        // As PostShiba: checked whole first, nothing stored when any of it is refused.
        const tenant = tenantBy(body.tenant);
        if (!tenant) {
          return refuse(422, "invalid", "tenant");
        }
        if (!logins.includes(tenant.id)) {
          return refuse(403, "cluster_not_ready", "cluster");
        }
        const from = String(body.from ?? "");
        const host = /@([^>\s]+)>?\s*$/.exec(from)?.[1]?.toLowerCase();
        if (![...domains.values()].some((d) => d.name === host && d.tenantId === tenant.id && d.verified)) {
          return refuse(403, "domain_unverified", "from");
        }
        const messages = (Array.isArray(body.messages) ? body.messages : []) as { to?: unknown; variables?: Record<string, string>; headers?: Record<string, string>; unique_args?: Record<string, string> }[];
        if (messages.length === 0 || messages.length > 1000) {
          return refuse(422, messages.length ? "too_many_recipients" : "invalid", "messages");
        }
        const bad = messages.findIndex((message) => typeof message.to !== "string" || !/^[^\s@<>]+@[^\s@<>]+$/.test(message.to) || fake.invalid.has(message.to));
        if (bad >= 0) {
          return refuse(422, "invalid", `messages[${bad}].to`);
        }
        const reference = typeof body.reference === "string" ? body.reference : null;
        const record: PostShibaFakeBulk = { id: id(), reference, tenant: tenant.slug, total: messages.length, failed: [], submittedAt: new Date().toISOString() };
        bulk.push(record);
        const answered: { to: string; message_id: string }[] = [];
        for (const message of messages) {
          const to = String(message.to);
          const messageId = `${randomUUID()}@postshiba.test`;
          answered.push({ to, message_id: messageId });
          if (suppressed.get(tenant.slug)?.has(to.toLowerCase())) {
            record.failed.push(to);
            continue;
          }
          const variables = { ...message.variables, email: to };
          const headers = { ...(body.headers as Record<string, string> | undefined), ...message.headers };
          const email: PostShibaFakeEmail = {
            from,
            to: [to],
            subject: liquid(String(body.subject ?? ""), variables),
            text: liquid(String(body.text ?? ""), variables),
            html: liquid(String(body.html ?? ""), variables),
            ...(typeof body.reply_to === "string" && { replyTo: body.reply_to }),
            headers,
            tenant: tenant.slug,
            uniqueArgs: { ...(body.unique_args as Record<string, string> | undefined), ...message.unique_args },
            messageId,
            ...(reference && { reference }),
          };
          sent.push(email);
          if (process.env.SMTP_HOST) {
            await nodemailer
              .createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 25), secure: false, ignoreTLS: true })
              .sendMail({ from, to, subject: email.subject, text: email.text, html: email.html, replyTo: email.replyTo, headers, messageId: `<${messageId}>` });
          }
        }
        if (instead) {
          return insteadAnswer(instead);
        }
        return answer(202, { id: record.id, reference, status: "accepted", cluster_id: CLUSTER, total_messages: messages.length, released_count: 0, failed_count: 0, messages: answered });
      }
      if (path === "/emails" && method === "POST") {
        const tenant = tenantBy(body.tenant);
        if (!tenant) {
          return refuse(422, "invalid", "tenant");
        }
        if (!logins.includes(tenant.id)) {
          return refuse(403, "cluster_not_ready", "cluster");
        }
        const from = String(body.from ?? "");
        const host = /@([^>\s]+)>?\s*$/.exec(from)?.[1]?.toLowerCase();
        if (![...domains.values()].some((d) => d.name === host && d.tenantId === tenant.id && d.verified)) {
          return refuse(403, "domain_unverified", "from");
        }
        const to = (Array.isArray(body.to) ? body.to : [body.to]).map(String);
        if (to.length === 0 || to.length > 50) {
          return refuse(422, to.length ? "too_many_recipients" : "invalid", "to");
        }
        const skipped = to.filter((address) => suppressed.get(tenant.slug)?.has(address.toLowerCase()));
        const messageId = `${randomUUID()}@postshiba.test`;
        const headers = (body.headers ?? {}) as Record<string, string>;
        const email: PostShibaFakeEmail = {
          from,
          to: to.filter((address) => !skipped.includes(address)),
          subject: String(body.subject ?? ""),
          text: String(body.text ?? ""),
          html: String(body.html ?? ""),
          ...(typeof body.reply_to === "string" && { replyTo: body.reply_to }),
          headers,
          ...(Array.isArray(body.attachments) && { attachments: body.attachments as PostShibaFakeEmail["attachments"] }),
          tenant: tenant.slug,
          uniqueArgs: (body.unique_args ?? {}) as Record<string, string>,
          messageId,
        };
        if (email.to.length > 0) {
          sent.push(email);
          if (process.env.SMTP_HOST) {
            // Composed from its parts, keeping its headers (PostShiba keeps Message-ID, In-Reply-To, References, List-*).
            await nodemailer
              .createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 25), secure: false, ignoreTLS: true })
              .sendMail({
                from,
                to: email.to,
                subject: email.subject,
                text: email.text,
                html: email.html,
                replyTo: email.replyTo,
                headers,
                messageId: headers["Message-ID"],
                attachments: email.attachments?.map((a) => ({ filename: a.filename, contentType: a.content_type, content: Buffer.from(a.content, "base64") })),
              });
          }
        }
        return answer(200, { queued: email.to.length > 0, message_id: messageId, from, to, suppressed: skipped, subject: email.subject, unique_args: email.uniqueArgs });
      }
      refuse(404, "not_found");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const fake: PostShibaFake = {
    url,
    env: {
      PROJECT_EMAIL_PROVIDERS: "postshiba",
      PROJECT_EMAIL_ON_HOST: "true",
      POSTSHIBA_API_URL: url,
      POSTSHIBA_API_KEY: FAKE_POSTSHIBA_KEY,
      POSTSHIBA_TEAM_ID: TEAM,
      POSTSHIBA_CLUSTER_ID: CLUSTER,
      POSTSHIBA_WEBHOOK_SECRET: FAKE_POSTSHIBA_WEBHOOK_SECRET,
      PROJECT_EMAIL_DKIM_KEY: dkim.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    },
    dkimRecord: `v=DKIM1; k=rsa; p=${dkim.publicKey.export({ type: "spki", format: "der" }).toString("base64")}`,
    tenants,
    logins,
    clusters: [CLUSTER],
    domains,
    findable,
    suppressed,
    cluster: { emails_per_hour: 4000, emails_per_day: 24000 },
    calls,
    sent,
    bulk,
    ignoreReference: false,
    missReference: false,
    invalid: new Set(),
    webhook: (events, { secret = FAKE_POSTSHIBA_WEBHOOK_SECRET, at = Math.floor(Date.now() / 1000) } = {}) => {
      const body = JSON.stringify(events);
      const signature = createHmac("sha256", secret).update(`${at}.${body}`).digest("hex");
      return { body, headers: new Headers({ "content-type": "application/json", "x-capsule-timestamp": String(at), "x-capsule-signature": `sha256=${signature}` }) };
    },
    received: new Map(),
    drained: new Map(),
    inbound: ({ to, raw, plusTag, auth = {} }, { secret = FAKE_POSTSHIBA_INBOUND_SECRET, at = Math.floor(Date.now() / 1000) } = {}) => {
      const messageId = id();
      fake.received.set(`${INBOX}/${messageId}`, raw);
      const body = JSON.stringify({
        id: messageId,
        inbox_id: INBOX,
        to,
        envelope: { mail_from: "sender@example.com", rcpt_to: to, plus_tag: plusTag ?? null },
        authentication: {
          spf: { result: auth.spf ?? "pass" },
          dkim: (auth.dkim ?? ["pass"]).map((result) => ({ result, domain: "example.com" })),
          dmarc: { result: auth.dmarc ?? "pass" },
        },
        drain_status: "pending",
      });
      const signature = createHmac("sha256", secret).update(`${at}.${body}`).digest("hex");
      return { body, headers: new Headers({ "content-type": "application/json", "x-capsule-timestamp": String(at), "x-capsule-signature": `sha256=${signature}` }) };
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
  return fake;
}

/** A key given with a domain: its selector and PEM (none: PostShiba's own records), or "invalid" where PostShiba would refuse it. */
function keyOf(given: Record<string, unknown>): { selector: string; pem: string } | "invalid" | undefined {
  if (!given.dkim_manual) {
    return undefined;
  }
  try {
    const key = createPrivateKey(String(given.dkim_private_key));
    return key.asymmetricKeyType === "rsa" && /^[a-z0-9-]{1,63}$/i.test(String(given.dkim_selector)) ? { selector: String(given.dkim_selector), pem: String(given.dkim_private_key) } : "invalid";
  } catch {
    return "invalid";
  }
}

/** The Liquid PostShiba renders in a bulk call's parts, as far as Tuti uses it: `{{ name }}` from the message's variables, and `{{ "text" }}`. */
function liquid(template: string, variables: Record<string, string>): string {
  return template.replace(/\{\{\s*(?:"([^"]*)"|([a-z_]+))\s*\}\}/g, (_, literal: string | undefined, name: string | undefined) => literal ?? variables[name!] ?? "");
}
