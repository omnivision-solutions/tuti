import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, replace: () => {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/server/inbox", () => ({}));

const { CustomDomainSettings } = await import("./custom-domain");
const { checkedToast, EmailDomainSettings, removedNote } = await import("./inbox/email-domain");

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

const own = (verified: boolean, error: string | null, { included = true, received = true, returnPathMissing = false, fixBy = null as Date | null, records = [1, 2, 3].map((n) => ({ type: "CNAME" as const, name: `t${n}._domainkey.example.com`, value: `t${n}.dkim.amazonses.com` })) } = {}) =>
  renderToStaticMarkup(
    createElement(EmailDomainSettings, {
      projectSlug: "acme",
      supportAddress: "e2e-inbox@example.com",
      own: {
        included,
        address: "e2e-support@example.com",
        records,
        verified,
        error,
        returnPathMissing,
        fixBy,
        receivedAt: received ? new Date() : null,
      },
    }),
  );

test("the own address's row says where it stands (sending first, then receiving) and where replies come from", () => {
  // The row is the first thing rendered: its line, then its status.
  const row = (html: string) => /Replies come from <span[^>]*>([^<]+)<\/span>\.<\/p><\/div><div[^>]*><span[^>]*>([^<]+)</.exec(html)?.slice(1);
  expect(row(own(false, null))).toEqual(["e2e-inbox@example.com", "Waiting for DNS"]);
  expect(row(own(false, "Amazon SES doesn't have this domain for you any more: remove it and add it again"))).toEqual(["e2e-inbox@example.com", "Not verified"]);
  expect(row(own(true, null, { received: false }))).toEqual(["e2e-support@example.com", "No email received yet"]);
  expect(row(own(true, null))).toEqual(["e2e-support@example.com", "Working"]);
  // Downgraded: verified, but replies come from the support address.
  expect(row(own(true, null, { included: false }))).toEqual(["e2e-inbox@example.com", "Not on your plan"]);
  // And before its records were in: the plan is what's missing, not DNS.
  expect(row(own(false, null, { included: false }))).toEqual(["e2e-inbox@example.com", "Not on your plan"]);
});

test("the own address's 3 records, checked together: pending, then verified; after a failure (which may not be theirs) they have none", () => {
  expect(statuses(own(false, null))).toEqual(["CNAME Pending", "CNAME Pending", "CNAME Pending"]);
  expect(statuses(own(true, null))).toEqual(["CNAME Verified", "CNAME Verified", "CNAME Verified"]);
  expect(statuses(own(false, "Amazon SES doesn't have this domain for you any more: remove it and add it again"))).toEqual(["CNAME", "CNAME", "CNAME"]);
});

test("each Copy button is named for its record: numbered where a type repeats, as the own address's 3 CNAMEs", () => {
  const names = (html: string) => [...html.matchAll(/aria-label="(Copy [^"]+)"/g)].map(([, name]) => name);
  expect(names(own(false, null))).toEqual(["CNAME 1", "CNAME 2", "CNAME 3"].flatMap((tag) => [`Copy ${tag} name`, `Copy ${tag} content`]).concat(["Copy forwarding from", "Copy forwarding to"]));
  expect(names(domain("pending", null))).toEqual(["Copy CNAME name", "Copy CNAME content", "Copy TXT name", "Copy TXT content"]);
});

test("a domain that sends while its record needs fixing isn't called set up: a flattened one says so, one without its return path shows that record missing", () => {
  const records = [
    { type: "CNAME" as const, name: "tuti._domainkey.example.com", value: "k1.dkim.tuti.email" },
    { type: "CNAME" as const, name: "rp.example.com", value: "k1.rp.tuti.email" },
  ];
  const row = (html: string) => /Replies come from <span[^>]*>([^<]+)<\/span>\.<\/p><\/div><div[^>]*><span[^>]*>([^<]+)</.exec(html)?.slice(1);
  const flattened = own(true, "Your DNS provider answers for tuti._domainkey.example.com with what it points to, not the record: turn off CNAME flattening for it", { records });
  expect(row(flattened)).toEqual(["e2e-support@example.com", "Fix DNS"]);
  expect(flattened).toContain("turn off CNAME flattening for it. Replies still come from e2e-support@example.com for now.");
  // Its "Sending emails" step is the current one, not done.
  const sendingStep = (html: string) => /<li aria-current="step"[^>]*>.*?<h3[^>]*>([^<]+)</.exec(html)?.[1];
  expect(sendingStep(flattened)).toBe("Sending emails");
  expect(flattened).not.toContain(">Verified<");

  const noReturnPath = own(true, null, { records, returnPathMissing: true });
  expect(row(noReturnPath)).toEqual(["e2e-support@example.com", "Return path missing"]);
  expect(statuses(noReturnPath)).toEqual(["CNAME Verified", "CNAME Missing"]);
  expect(sendingStep(noReturnPath)).toBe("Sending emails");
  expect(sendingStep(own(true, null, { records }))).not.toBe("Sending emails");
  expect(noReturnPath).toContain("Your return path record, rp.example.com, isn&#x27;t found: add it as shown.");
  // Both can be checked again by hand, beside the test email; a domain that's set up only has the test email.
  expect(flattened).toContain(">Check DNS<");
  expect(noReturnPath).toContain(">Check DNS<");
  expect(flattened).toContain("Send a test email");
  expect(own(true, null, { records })).not.toContain(">Check DNS<");
});

test("a domain whose record is missed says when to fix it before, with its hour in UTC, sending or stopped", () => {
  const fixBy = new Date("2026-12-20T04:00:00Z");
  const flattened = "Your DNS provider answers for tuti._domainkey.example.com with what it points to, not the record: turn off CNAME flattening for it";
  expect(own(true, flattened, { fixBy })).toContain("Replies still come from e2e-support@example.com for now. Fix it before 20 December 2026, 04:00 UTC, or example.com is removed.");
  const stopped = own(false, "It stopped sending: its record tuti._domainkey.example.com points elsewhere: change it to the value shown", { fixBy });
  expect(stopped).toContain("until it&#x27;s verified again. Fix it before 20 December 2026, 04:00 UTC, or example.com is removed.");
  expect(own(false, "It stopped sending: its record tuti._domainkey.example.com points elsewhere: change it to the value shown")).not.toContain("is removed");
  // Never verified, its records not in yet: no error, but it's let go too, so the date shows.
  expect(own(false, null, { fixBy })).toContain("then check. Until then, replies come from e2e-inbox@example.com. Add them before 20 December 2026, 04:00 UTC, or example.com is removed.");
  // Off the plan with no error, the records are what's missing, not the plan: upgrading alone wouldn't keep it.
  expect(own(false, null, { fixBy, included: false })).toContain("until it does. Add its DNS records before 20 December 2026, 04:00 UTC, or example.com is removed.");
  // Off the plan, it's still let go: the error and the date show after the plan's line.
  expect(own(true, "It stopped sending: its record tuti._domainkey.example.com points elsewhere: change it to the value shown", { included: false, fixBy })).toContain(
    "until it does. It stopped sending: its record tuti._domainkey.example.com points elsewhere: change it to the value shown. Fix it before 20 December 2026, 04:00 UTC, or example.com is removed.",
  );
});

test("checking by hand says what it found: set up; still sending with its DNS to fix, what to fix; or not found yet", () => {
  const address = "e2e-support@example.com";
  expect(checkedToast(address, { verified: true, error: null, returnPathMissing: false })).toEqual({ kind: "success", text: `${address} is verified` });
  expect(checkedToast(address, { verified: true, error: "Your DNS provider answers for tuti._domainkey.example.com with what it points to, not the record: turn off CNAME flattening for it", returnPathMissing: false })).toEqual({
    kind: "info",
    text: "Your DNS provider answers for tuti._domainkey.example.com with what it points to, not the record: turn off CNAME flattening for it.",
  });
  expect(checkedToast(address, { verified: true, error: null, returnPathMissing: true }).text).toBe("Your return path record, rp.example.com, isn't found yet: add it as shown.");
  expect(checkedToast(address, { verified: false, error: null, returnPathMissing: false }).text).toContain("Not found yet");
  // A check that just stopped it says why, not "not found yet".
  expect(checkedToast(address, { verified: false, error: "It stopped sending: your DNS provider answers for tuti._domainkey.example.com with what it points to, not the record: turn off CNAME flattening for it", returnPathMissing: false })).toEqual({
    kind: "info",
    text: "It stopped sending: your DNS provider answers for tuti._domainkey.example.com with what it points to, not the record: turn off CNAME flattening for it.",
  });
});

test("removing the address says where replies come from next: the support address, or the project's next domain, which takes its place", () => {
  const own = { included: true, address: "e2e-support@example.com", records: [], verified: true, error: null, returnPathMissing: false, receivedAt: null };
  const support = "support@acme.tuti.email";
  expect(removedNote(own, support)).toBe(`Replies come from ${support} again.`);
  const next = (verified: boolean) => ({ ...own, domains: [{ address: own.address, verified: true }, { address: "e2e-hello@b.example.com", verified }] });
  expect(removedNote(next(true), support)).toBe("Replies come from e2e-hello@b.example.com instead.");
  expect(removedNote(next(false), support)).toBe(`e2e-hello@b.example.com takes its place: replies come from ${support} until it's verified.`);
  // On a plan without it, from the support address either way.
  expect(removedNote({ ...next(true), included: false }, support)).toBe(`Replies come from ${support} again.`);
  expect(removedNote({ ...next(false), included: false }, support)).toBe(`Replies come from ${support} again.`);
});
