import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, replace: () => {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/server/inbox", () => ({}));

const { CustomDomainSettings } = await import("./custom-domain");
const { DnsRecordList } = await import("./dns-setup");
const { checkedToast, domainStatus, EmailDomainSettings, recordStatuses, recordsNote, removedNote } = await import("./inbox/email-domain");

/** Each record's row: its type and its status ("" where it has none). */
const statuses = (html: string) =>
  [...html.matchAll(/<tr[^>]*><td[^>]*>([A-Z]+)<\/td>.*?<\/tr>/g)].map(([row, type]) => `${type} ${/>(Verified|Pending|Missing|Failed)</.exec(row)?.[1] ?? ""}`.trim());

const records = [
  { type: "CNAME" as const, name: "help.example.com", value: "customers.tuti.so" },
  { type: "TXT" as const, name: "_tuti.help.example.com", value: "tuti-verify=abc" },
];
const domain = (status: "pending" | "verified", certificate: "pending" | "active" | "failed" | null) =>
  renderToStaticMarkup(
    createElement(CustomDomainSettings, { projectSlug: "acme", domain: { hostname: "help.example.com", status, certificate, records }, portalAddress: "acme.tuti.so", protocol: "https:" }),
  );

test("a custom domain's TXT record is pending until it's verified; its CNAME has a status only once Cloudflare checks it, for its certificate", () => {
  expect(statuses(domain("pending", null))).toEqual(["CNAME", "TXT Pending"]);
  expect(statuses(domain("verified", "pending"))).toEqual(["CNAME Pending", "TXT Verified"]);
  expect(statuses(domain("verified", "active"))).toEqual(["CNAME Verified", "TXT Verified"]);
  expect(statuses(domain("verified", "failed"))).toEqual(["CNAME Failed", "TXT Verified"]);
  // The server's own proxy gets its certificates: nothing checks the CNAME.
  expect(statuses(domain("verified", null))).toEqual(["CNAME", "TXT Verified"]);
});

const serverRecords = (domain: string) => [
  { type: "CNAME" as const, name: `tuti._domainkey.${domain}`, value: "k1.dkim.tuti.email" },
  { type: "CNAME" as const, name: `rp.${domain}`, value: "k1.rp.tuti.email" },
];
type Domain = Parameters<typeof recordStatuses>[0];
const at = (domain: string, fields: Partial<Domain> = {}): Domain => ({
  domain,
  address: `e2e-support@${domain}`,
  records: serverRecords(domain),
  verified: false,
  sending: fields.verified ?? false,
  checkedAt: new Date(),
  error: null,
  returnPathMissing: false,
  fixBy: null,
  receivedAt: null,
  ...fields,
});
type From = { name: string | null; address: string } | null;
const noDefaults: Record<"default" | "conversations" | "changelog" | "feedback" | "signIn", From> = { default: null, conversations: null, changelog: null, feedback: null, signIn: null };
const screen = (domains: Domain[], { included = true, senders = [] as { kind: "default" | "changelog"; name: string | null; address: string }[], defaults = noDefaults } = {}) =>
  renderToStaticMarkup(createElement(EmailDomainSettings, { projectSlug: "acme", projectName: "Acme", supportAddress: "e2e-inbox@example.com", own: { included, domains, senders, defaults } }));
/** Each domain's row: its name, its state, its line ("" without one) and whether it offers its records. */
const rows = (html: string) =>
  html
    .split('data-slot="setting-row"')
    .flatMap((row) => {
      const name = /<span class="[^"]*wrap-anywhere">([^<]+)</.exec(row)?.[1];
      return name ? [[name, /data-slot="badge"[^>]*>(?:<span[^>]*><\/span>)?([^<]+)</.exec(row)?.[1], /<p[^>]*>([^<]*)<\/p>/.exec(row)?.[1] ?? "", row.includes("View DNS records")]] : [];
    });

test("each domain is a row with its state on the right; only one waiting or needing a fix offers its records, and a line says what's wrong", () => {
  const flattened = "Your DNS provider answers for tuti._domainkey.b.example.com with what it points to, not the record: turn off CNAME flattening for it";
  const html = screen([at("a.example.com", { verified: true }), at("b.example.com", { verified: true, error: flattened }), at("c.example.com"), at("d.example.com", { verified: true, returnPathMissing: true })]);
  expect(rows(html)).toEqual([
    ["a.example.com", "Verified", "", false],
    ["b.example.com", "Fix DNS", `${flattened}.`, true],
    ["c.example.com", "Waiting for DNS", "", true],
    ["d.example.com", "Return path missing", "", true],
  ]);
  // Never verified, and let go: not verified. Off the plan: the plan first, and what's wrong still said, as it's still removed on its deadline.
  expect(rows(screen([at("a.example.com", { error: "It stopped sending: its record points elsewhere" })]))[0]!.slice(1, 3)).toEqual(["Not verified", "It stopped sending: its record points elsewhere."]);
  expect(rows(screen([at("a.example.com", { verified: true, error: "Its DKIM record is no longer found" })], { included: false }))[0]!.slice(1, 3)).toEqual(["Not on your plan", "Its DKIM record is no longer found."]);
});

test("a domain's records say what's wrong, off the plan too (it's still removed on its deadline), else what to do", () => {
  const flattened = at("a.example.com", { verified: true, error: "Your DNS provider answers flattened: turn off CNAME flattening for it", fixBy: new Date() });
  expect(recordsNote(flattened, false)).toBe("Your plan doesn't include sending from your own domain. Your DNS provider answers flattened: turn off CNAME flattening for it.");
  expect(recordsNote(flattened, true)).toBe("Your DNS provider answers flattened: turn off CNAME flattening for it.");
  expect(recordsNote(at("a.example.com"), false)).toBe("Your plan doesn't include sending from your own domain.");
  expect(recordsNote(at("a.example.com"), true)).toBe("Add these 2 records at your domain's DNS provider, then check.");
});

test("a domain whose record is missed says when to fix it by, with its hour in UTC, sending or stopped", () => {
  const fixBy = new Date("2026-12-20T04:00:00Z");
  const line = (fields: Partial<Domain>) => rows(screen([at("a.example.com", { fixBy, ...fields })]))[0]![2];
  expect(line({ verified: true, error: "Your DNS provider answers flattened" })).toBe("Fix it before 20 December 2026, 04:00 UTC, or it&#x27;s removed.");
  expect(line({ error: "It stopped sending: its record points elsewhere" })).toBe("Fix it before 20 December 2026, 04:00 UTC, or it&#x27;s removed.");
  // Never verified, its records not in yet: no error, but it's let go too.
  expect(line({})).toBe("Add its records before 20 December 2026, 04:00 UTC, or it&#x27;s removed.");
});

test("each record has its own state: the return path as Tuti last found it, the DKIM record with the domain; a domain on its provider's records, each as the domain is", () => {
  expect(recordStatuses(at("a.example.com", { checkedAt: null }))).toEqual(["pending", "pending"]);
  // Its return path found before its DKIM record is verified.
  expect(recordStatuses(at("a.example.com"))).toEqual(["pending", "verified"]);
  expect(recordStatuses(at("a.example.com", { returnPathMissing: true }))).toEqual(["pending", "pending"]);
  expect(recordStatuses(at("a.example.com", { verified: true }))).toEqual(["verified", "verified"]);
  expect(recordStatuses(at("a.example.com", { verified: true, returnPathMissing: true }))).toEqual(["verified", "missing"]);
  // An error about the record fails it; one saying the record is right (the provider checking it again, the server's records) doesn't.
  expect(recordStatuses(at("a.example.com", { verified: true, error: "Your DNS provider answers for tuti._domainkey.a.example.com with what it points to, not the record: turn off CNAME flattening for it" }))).toEqual(["failed", "verified"]);
  expect(recordStatuses(at("a.example.com", { verified: true, error: "Its DKIM record is no longer found: check it with your DNS provider" }))).toEqual(["failed", "verified"]);
  expect(recordStatuses(at("a.example.com", { verified: true, error: "Its record is right: the email provider is checking it again" }))).toEqual(["verified", "verified"]);
  // The row's state agrees: nothing for the team to fix is never "Fix DNS".
  expect(domainStatus(at("a.example.com", { verified: true, error: "Its record is right: the email provider is checking it again" }), true)).toEqual({ label: "Checking", variant: "highlight" });
  expect(domainStatus(at("a.example.com", { verified: true, error: "This server's own mail records aren't set up yet, so it can't be verified: nothing to change on your side, it's checked again daily" }), true).label).toBe("Checking");
  expect(domainStatus(at("a.example.com", { verified: true, error: "Its DKIM record is no longer found: check it with your DNS provider" }), true).label).toBe("Fix DNS");
  expect(recordStatuses(at("a.example.com", { error: "This server's own mail records aren't set up yet, so it can't be verified: nothing to change on your side, it's checked again daily" }))[0]).toBe("verified");
  const provider = [1, 2, 3].map((n) => ({ type: "CNAME" as const, name: `t${n}._domainkey.a.example.com`, value: `t${n}.dkim.amazonses.com` }));
  expect(recordStatuses(at("a.example.com", { records: provider, returnPathMissing: true }))).toEqual(["pending", "pending", "pending"]);
  expect(recordStatuses(at("a.example.com", { records: provider, verified: true }))).toEqual(["verified", "verified", "verified"]);
});

test("each Copy button is named for its record: numbered where a type repeats", () => {
  const names = (html: string) => [...html.matchAll(/aria-label="(Copy [^"]+)"/g)].map(([, name]) => name);
  expect(names(renderToStaticMarkup(createElement(DnsRecordList, { records: serverRecords("a.example.com"), label: "DNS records" })))).toEqual(
    ["CNAME 1", "CNAME 2"].flatMap((tag) => [`Copy ${tag} name`, `Copy ${tag} content`]),
  );
  expect(names(domain("pending", null))).toEqual(["Copy CNAME name", "Copy CNAME content", "Copy TXT name", "Copy TXT content"]);
});

test("checking by hand says what it found: set up; still sending with its DNS to fix, what to fix; or not found yet", () => {
  const name = "example.com";
  expect(checkedToast(name, { verified: true, error: null, returnPathMissing: false })).toEqual({ kind: "success", text: `${name} is verified` });
  expect(checkedToast(name, { verified: true, error: "Your DNS provider answers flattened: turn off CNAME flattening for it", returnPathMissing: false })).toEqual({
    kind: "info",
    text: "Your DNS provider answers flattened: turn off CNAME flattening for it.",
  });
  expect(checkedToast(name, { verified: true, error: null, returnPathMissing: true }).text).toBe("Your return path record, rp.example.com, isn't found yet.");
  expect(checkedToast(name, { verified: false, error: null, returnPathMissing: false }).text).toContain("Not found yet");
});

test("removing a domain says where replies come from next, as ownSender works it out without it: a sender still sending, the first (the next taking its place), or the support address", () => {
  const support = "e2e-inbox@example.com";
  type Sender = { kind: "default" | "conversations"; name: null; address: string };
  const own = (next: boolean | null, { included = true, senders = [] as Sender[] } = {}) => ({
    included,
    senders,
    domains: [at("a.example.com", { verified: true }), ...(next === null ? [] : [at("b.example.com", { verified: next, address: "e2e-hello@b.example.com" })])],
  });
  expect(removedNote(own(null), "a.example.com", support)).toBe(`Replies come from ${support}.`);
  expect(removedNote(own(true), "a.example.com", support)).toBe("Replies come from e2e-hello@b.example.com.");
  expect(removedNote(own(false), "a.example.com", support)).toBe(`e2e-hello@b.example.com takes its place: replies come from ${support} until it's verified.`);
  // On a plan without it, from the support address either way.
  expect(removedNote(own(true, { included: false }), "a.example.com", support)).toBe(`Replies come from ${support}.`);
  // Another domain: the first stays.
  expect(removedNote(own(true), "b.example.com", support)).toBe("Replies come from e2e-support@a.example.com.");
  // The replies' sender, else the default one, where its domain still sends; never one on the domain removed.
  expect(removedNote(own(true, { senders: [{ kind: "conversations", name: null, address: "e2e-help@b.example.com" }] }), "a.example.com", support)).toBe("Replies come from e2e-help@b.example.com.");
  expect(removedNote(own(true, { senders: [{ kind: "default", name: null, address: "e2e-news@b.example.com" }] }), "b.example.com", support)).toBe("Replies come from e2e-support@a.example.com.");
  // The next domain verified but taking a new key: nothing goes from it meanwhile, its sender's left out too.
  const stepping = { included: true, senders: [{ kind: "conversations" as const, name: null, address: "e2e-help@b.example.com" }], domains: [at("a.example.com", { verified: true }), at("b.example.com", { verified: true, sending: false, address: "e2e-hello@b.example.com" })] };
  expect(removedNote(stepping, "a.example.com", support)).toBe(`e2e-hello@b.example.com takes its place: replies come from ${support} until its new key is in.`);
});

test("senders show once a domain is verified, on the plan; a kind left to the default names what support.get says it falls back to", () => {
  expect(screen([at("a.example.com")])).not.toContain("Default sender");
  expect(screen([at("a.example.com", { verified: true })], { included: false })).not.toContain("Default sender");
  // Nothing falling back to an own domain: the changelog isn't emailed, the rest go from the Tuti address.
  const tuti = screen([at("a.example.com", { verified: true })]);
  expect(tuti).toContain("Default sender");
  expect(tuti).toContain("Use default (not sent)");
  expect(tuti).toContain("Use default (your Tuti address)");
  // A sender whose domain doesn't send (not verified, or removed) isn't used: it's shown as such, so choosing the default
  // clears it; a kind left to the default names it.
  const unsent = screen([at("a.example.com", { verified: true }), at("b.example.com")], {
    senders: [{ kind: "default", name: null, address: "e2e-news@b.example.com" }],
    defaults: { ...noDefaults, conversations: { name: null, address: "e2e-support@a.example.com" } },
  });
  expect(unsent).toContain("Acme &lt;e2e-news@b.example.com&gt; (not in use)");
  expect(unsent).toContain("Use default (e2e-support@a.example.com)");
  // Its domain verified but taking a new key: paused for the step's hour, then used again (the changelog waits for it),
  // so it stays the kind's sender, never one to clear.
  const stepping = screen([at("a.example.com", { verified: true }), at("b.example.com", { verified: true, sending: false })], {
    senders: [{ kind: "changelog", name: null, address: "e2e-news@b.example.com" }],
  });
  expect(stepping).not.toContain("(not in use)");
});
