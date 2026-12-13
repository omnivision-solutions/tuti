import { log } from "./log";
import { projectEmailProviders } from "./project-email";

/**
 * PostShiba's API (docs/plan.md, Email providers, EP8): projects' email, sent under their tenants, and teams' own
 * domains. On where `PROJECT_EMAIL_PROVIDERS` lists `postshiba` (its settings are checked at startup,
 * `assertProjectEmailSettings`); `POSTSHIBA_API_URL` points tests at its fake (`@tuti/testkit/postshiba`). Projects'
 * email reaches it through `emailProvider` (@tuti/jobs), never by asking here whether PostShiba is on.
 */

/** A sending domain, as PostShiba has it. */
export type PostShibaDomain = {
  id: string;
  name: string;
  /** Its tenant's slug. */
  tenant: string;
  /** May send: its DKIM verified (a key of one's own sends before its return path does), and not suspended. */
  sendingAllowed: boolean;
  /** Its DKIM key is one given (`dkim_manual`), under this selector. */
  manual: boolean;
  selector: string;
  /** PostShiba's own DKIM record (a domain on its records): the CNAME's name and target. */
  dkimCname: { name: string; value: string } | null;
  /** Its return path's name (`rp.<domain>`, always) and the CNAME's target. */
  returnPath: { name: string; value: string };
};

/** One email, in the parts `POST /emails` takes (it composes the message, keeping the headers given). */
export type PostShibaEmail = {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
  reply_to?: string;
  headers: Record<string, string>;
  attachments?: { filename: string; content_type: string; content: string }[];
  tenant: string;
  unique_args: Record<string, string>;
};

/**
 * One message to many (`POST /emails/bulk`), each with their own copy: its subject, HTML, text and headers are Liquid,
 * rendered per recipient with that message's `variables`. At most 1,000 messages. `reference` names the call, for a
 * lookup (it takes no idempotency key).
 */
export type PostShibaBulkEmail = {
  from: string;
  subject: string;
  html: string;
  text: string;
  reply_to?: string;
  headers: Record<string, string>;
  tenant: string;
  reference: string;
  unique_args: Record<string, string>;
  messages: { to: string; variables: Record<string, string>; headers: Record<string, string>; unique_args: Record<string, string> }[];
};

/**
 * PostShiba's answer to a bulk call, which it takes whole or refuses whole: `accepted`, with each copy's Message-ID in
 * the messages' order; or refused: `later` (a 429, or a 5xx saying nothing was sent: may pass later; `retryAfter` in
 * milliseconds, where it said), `recipient` (`invalid` on one message's address: `index`), `tooLarge` (a 413), `full` (more
 * than the cluster's 24 hours take), `other` (the key, the tenant, its login or its domain, or the message); or `lost`:
 * no answer, or one that doesn't say whether it was taken (a timeout, a 5xx not marked retryable).
 */
export type PostShibaBulkAnswer =
  | { accepted: true; messageIds: string[] }
  | { accepted: false; refused: "later" | "recipient" | "tooLarge" | "full" | "other" | "lost"; error: string; index?: number; retryAfter?: number };

export type PostShiba = {
  /** A tenant by its slug, made (with `name`) where the team hasn't one: its id. */
  tenant(slug: string, name: string): Promise<string>;
  /** Makes an SMTP login for a tenant on the cluster, which its API sends need; the password, shown once, isn't kept. */
  createLogin(tenantId: string): Promise<void>;
  /** A domain the team has, or null. */
  domain(name: string): Promise<PostShibaDomain | null>;
  /** Adds a domain to a tenant, signing with `key` (its selector and private half, PKCS #1 base64) where given: null if the team has it already. */
  addDomain(name: string, tenantId: string, key?: { selector: string; privateKey: string }): Promise<PostShibaDomain | null>;
  /** Gives a domain another key: PostShiba stops it sending until it's verified again. */
  setKey(id: string, key: { selector: string; privateKey: string }): Promise<void>;
  /** Runs PostShiba's check of a domain's records now (it doesn't again on its own, past a few minutes), and answers its state. */
  verify(id: string): Promise<PostShibaDomain>;
  /** Deletes a domain (nothing if it's gone). */
  removeDomain(id: string): Promise<void>;
  /**
   * Sends one email (`POST /emails`) under its tenant: PostShiba's Message-ID for it. Fails if PostShiba refuses it. `waits`:
   * the time its sender has spent waiting out 429s (SEND_WAIT_MS), shared by every email that sender sends.
   */
  sendEmail(email: PostShibaEmail, waits?: { ms: number }): Promise<string>;
  /** Sends one message to many (`POST /emails/bulk`): never throws, nor sends again. */
  sendBulk(email: PostShibaBulkEmail): Promise<PostShibaBulkAnswer>;
  /**
   * A lookup of bulk calls (`GET /emails/bulk`), for one pass over a few: whether PostShiba took a call by its reference,
   * made at or after `since`, throwing when it can't say. Its list is the team's newest 100, so a call missing from it
   * is taken as not made only where the team's list reaches back past `since` (fewer than 100, its whole history, or its
   * oldest made before then). The unfiltered list is fetched once a lookup, and `request` runs before each request (it
   * throws where there's no room for one).
   */
  bulkLookup(request: () => Promise<void>): (reference: string, since: Date) => Promise<boolean>;
  /** The cluster's limits (`GET /clusters/{id}`, a boost included): emails in the clock's hour, and in any 24 hours. */
  cluster(): Promise<{ perHour: number; perDay: number }>;
  /**
   * A received message's raw MIME (`GET /inboxes/{inbox}/inbound_messages/{id}`), which its JSON webhook doesn't carry.
   * "gone": PostShiba no longer has it (a 404, or no raw once its webhook delivered or gave up: `drain_status` delivered
   * or dead); "notAdmin": the key can't read it (a 403, or no raw while it's still to be delivered: only a team admin's
   * key gets raw).
   */
  inboundRaw(inboxId: string, id: string): Promise<string | "gone" | "notAdmin">;
};

/** The most PostShiba's clock and Tuti's may be apart, for a bulk call's lookup (bulkLookup). */
const SKEW_MS = 60_000;

/** The most a PostShiba call may take. */
const TIMEOUT_MS = 20_000;

/**
 * The longest a sender's emails refused with a 429 wait, in all, for PostShiba's `Retry-After` before they're sent again:
 * one sender is one job run's (a post's voters emailed one after another) or one request's, so this stays well inside a
 * job's time (Hatchet's default is a minute, and a send's calls take up to TIMEOUT_MS each) and a request's. A longer wait
 * (its API's minute or the cluster's hour full) fails the send now, for its job's next try.
 */
const SEND_WAIT_MS = 10_000;

type Answer = Record<string, unknown>;

/** The PEM PostShiba takes for a key given as PKCS #1 base64 (`projectEmailDkimKey`'s). */
const pem = (base64: string) => `-----BEGIN RSA PRIVATE KEY-----\n${base64.match(/.{1,64}/g)!.join("\n")}\n-----END RSA PRIVATE KEY-----\n`; // gitleaks:allow (a PEM wrapper, no key in it)

const domainOf = (answer: Answer): PostShibaDomain => ({
  id: String(answer.id),
  name: String(answer.name),
  tenant: String(answer.tenant ?? ""),
  sendingAllowed: answer.sending_allowed === true && answer.suspended !== true,
  manual: answer.dkim_manual === true,
  selector: String(answer.dkim_selector ?? ""),
  dkimCname: typeof answer.dkim_cname_target === "string" && answer.dkim_cname_target ? { name: String(answer.dkim_cname_host), value: answer.dkim_cname_target } : null,
  returnPath: { name: String(answer.return_path_host ?? `rp.${String(answer.name)}`), value: String(answer.return_path_target ?? "") },
});

/** PostShiba's API, or null on a server that doesn't list it. */
export function postShiba(): PostShiba | null {
  const env = process.env;
  if (!projectEmailProviders().includes("postshiba")) {
    return null;
  }
  const base = (env.POSTSHIBA_API_URL || "https://app.postshiba.com/api/v1").replace(/\/$/, "");
  const team = `/teams/${env.POSTSHIBA_TEAM_ID}`;
  const cluster = env.POSTSHIBA_CLUSTER_ID!;

  /** Calls the API: its answer, or `{ status, error }` where it refused (its error string, e.g. `domain_unverified`). */
  const call = async (
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ ok: true; status: number; answer: unknown } | { ok: false; status: number; error: string; field?: string; retryable?: boolean; retryAfter?: number }> => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${env.POSTSHIBA_API_KEY}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text();
    let answer: unknown = null;
    try {
      answer = text ? JSON.parse(text) : null;
    } catch {
      // Not JSON: its status says it.
    }
    if (response.ok) {
      return { ok: true, status: response.status, answer };
    }
    const { error, field, retryable } = (answer ?? {}) as { error?: unknown; field?: unknown; retryable?: unknown };
    // Seconds (its only form here); a date or nothing says no time.
    const after = Number(response.headers.get("retry-after") ?? NaN);
    return {
      ok: false,
      status: response.status,
      error: typeof error === "string" ? error : text.slice(0, 200),
      ...(typeof field === "string" && { field }),
      ...(typeof retryable === "boolean" && { retryable }),
      ...(Number.isFinite(after) && after >= 0 && { retryAfter: after * 1000 }),
    };
  };
  const must = async (method: string, path: string, body?: unknown) => {
    const result = await call(method, path, body);
    if (!result.ok) {
      throw new Error(`PostShiba ${method} ${path} failed with ${result.status}: ${result.error}`);
    }
    return result.answer;
  };
  const tenants = async () => (await must("GET", `${team}/tenants`)) as { id: string; slug: string }[];
  const domains = async () => ((await must("GET", `${team}/sending_domains`)) as Answer[]).map(domainOf);

  return {
    tenant: async (slug, name) => {
      const found = (await tenants()).find((tenant) => tenant.slug === slug);
      if (found) {
        return found.id;
      }
      const made = await call("POST", `${team}/tenants`, { tenant: { name, slug } });
      if (made.ok) {
        return String((made.answer as Answer).id);
      }
      // Made by another run meanwhile.
      const again = (await tenants()).find((tenant) => tenant.slug === slug);
      if (!again) {
        throw new Error(`PostShiba didn't make the tenant ${slug}: ${made.status} ${made.error}`);
      }
      return again.id;
    },
    createLogin: async (tenantId) => {
      await must("POST", `${team}/clusters/${cluster}/smtp_credentials`, { smtp_credential: { tenant_id: tenantId } });
    },
    domain: async (name) => (await domains()).find((domain) => domain.name === name) ?? null,
    addDomain: async (name, tenantId, key) => {
      if ((await domains()).some((domain) => domain.name === name)) {
        return null;
      }
      const sendingDomain = { name, tenant_id: tenantId, ...(key && { dkim_selector: key.selector, dkim_manual: true, dkim_private_key: pem(key.privateKey) }) };
      return domainOf((await must("POST", `${team}/sending_domains`, { sending_domain: sendingDomain })) as Answer);
    },
    setKey: async (id, key) => {
      await must("PATCH", `/sending_domains/${id}`, { sending_domain: { dkim_selector: key.selector, dkim_manual: true, dkim_private_key: pem(key.privateKey) } });
    },
    verify: async (id) => domainOf((await must("POST", `/sending_domains/${id}/verify`)) as Answer),
    removeDomain: async (id) => {
      const result = await call("DELETE", `/sending_domains/${id}`);
      if (!result.ok && result.status !== 404) {
        throw new Error(`PostShiba DELETE /sending_domains/${id} failed with ${result.status}: ${result.error}`);
      }
    },
    sendEmail: async (email, waits = { ms: 0 }) => {
      let result: Awaited<ReturnType<typeof call>>;
      try {
        // A 429 sent nothing: sent again after the wait it asks for, while that's short (EP8, EP14). A second at least, so
        // one that keeps asking for none doesn't spend the key's sends a minute.
        for (;;) {
          result = await call("POST", "/emails", email);
          const asked = !result.ok && result.status === 429 ? result.retryAfter : undefined;
          const wait = asked === undefined ? undefined : Math.max(asked, 1000);
          if (wait === undefined || waits.ms + wait > SEND_WAIT_MS) {
            break;
          }
          // Taken from the sender's ten seconds before it's waited, so its other sends at once see it spent.
          waits.ms += wait;
          log.warn("PostShiba asked an email's send to wait", { tenant: email.tenant, ms: wait });
          await new Promise((resolve) => setTimeout(resolve, wait));
        }
      } catch (error) {
        // No answer: it may have been queued, so it isn't sent again here.
        log.error("PostShiba didn't answer an email's send", { tenant: email.tenant, error: error instanceof Error ? error.message : String(error) });
        throw new Error(`PostShiba didn't answer the email's send under ${email.tenant}`);
      }
      if (!result.ok) {
        log.error("PostShiba didn't send an email", { tenant: email.tenant, status: result.status, error: result.error });
        throw new Error(`PostShiba didn't send the email under ${email.tenant}: ${result.status} ${result.error}`);
      }
      // Every recipient on the tenant's suppression list: nothing sent, and PostShiba's `dropped` event says so.
      const id = (result.answer as { message_id?: unknown } | null)?.message_id;
      return typeof id === "string" ? id : "";
    },
    sendBulk: async (email) => {
      let result: Awaited<ReturnType<typeof call>>;
      try {
        result = await call("POST", "/emails/bulk", email);
      } catch (error) {
        // No answer: it may have been taken (looked up by its reference before anything's sent again or let go).
        return { accepted: false, refused: "lost", error: error instanceof Error ? error.message : String(error) };
      }
      if (result.ok) {
        // Its copies' ids, one a message: any other answer is one it can't be read from, so the call is looked up by its
        // reference as a lost answer is, never kept as sent from it (and never thrown).
        const messages = (result.answer as { messages?: unknown } | null)?.messages;
        const ids = Array.isArray(messages) ? messages.map((message) => (message as { message_id?: unknown } | null)?.message_id) : [];
        if (!Array.isArray(messages) || ids.length !== email.messages.length || ids.some((id) => typeof id !== "string" || id.trim() === "")) {
          return { accepted: false, refused: "lost", error: "PostShiba's answer to the bulk call can't be read" };
        }
        return { accepted: true, messageIds: ids as string[] };
      }
      const { status, error, field, retryable, retryAfter } = result;
      // A recipient's own address only: `invalid` on another of a message's fields (its headers, say) is Tuti's.
      const index = /^messages\[(\d+)\]\.to$/.exec(field ?? "")?.[1];
      const refused =
        status === 429 || (status >= 500 && retryable === true)
          ? "later"
          : status >= 500
            ? "lost"
            : status === 413
              ? "tooLarge"
              : status === 422 && error === "invalid" && index !== undefined
                ? "recipient"
                : status === 422 && error === "too_many_recipients"
                  ? "full"
                  : "other";
      return { accepted: false, refused, error: `${status} ${error}${field ? ` (${field})` : ""}`, ...(index !== undefined && { index: Number(index) }), ...(retryAfter !== undefined && { retryAfter }) };
    },
    bulkLookup: (request) => {
      type Send = { reference?: unknown; submitted_at?: unknown };
      const list = async (path: string) => {
        await request();
        const answer = await must("GET", path);
        if (!Array.isArray(answer)) {
          throw new Error(`PostShiba's answer to GET ${path} isn't a list`);
        }
        return answer as Send[];
      };
      // The same for every call looked up in the pass: fetched once (a failure too, so none of them can tell).
      let whole: Promise<Send[]> | undefined;
      return async (reference, since) => {
        if ((await list(`/emails/bulk?reference=${encodeURIComponent(reference)}`)).some((send) => send.reference === reference)) {
          return true;
        }
        whole ??= list("/emails/bulk");
        const all = await whole;
        // In it, though the filter missed it: taken.
        if (all.some((send) => send.reference === reference)) {
          return true;
        }
        // Missing: proof it wasn't taken only where the team's newest 100 reach back past the call (the reference filter
        // may search only those). The time allows for the clocks' skew.
        // An unreadable time is NaN: never proof.
        const oldest = Math.min(...all.map((send) => Date.parse(String(send.submitted_at))));
        if (all.length < 100 || oldest <= since.getTime() - SKEW_MS) {
          return false;
        }
        throw new Error(`PostShiba's newest 100 bulk sends don't reach back to the call, and it isn't among them`);
      };
    },
    cluster: async () => {
      const answer = (await must("GET", `/clusters/${cluster}`)) as Answer;
      if (typeof answer.emails_per_hour !== "number" || typeof answer.emails_per_day !== "number") {
        throw new Error("PostShiba's cluster has no limits in its answer");
      }
      return { perHour: answer.emails_per_hour, perDay: answer.emails_per_day };
    },
    inboundRaw: async (inboxId, id) => {
      const path = `/inboxes/${encodeURIComponent(inboxId)}/inbound_messages/${encodeURIComponent(id)}`;
      const result = await call("GET", path);
      if (!result.ok) {
        if (result.status === 404) {
          return "gone";
        }
        if (result.status === 403) {
          return "notAdmin";
        }
        throw new Error(`PostShiba GET ${path} failed with ${result.status}: ${result.error}`);
      }
      const { raw, drain_status } = (result.answer ?? {}) as Answer;
      if (typeof raw === "string") {
        return raw;
      }
      return drain_status === "delivered" || drain_status === "dead" ? "gone" : "notAdmin";
    },
  };
}
