// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

import type { OneClickDns } from "@/server/domain-connect";

vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => ({}) }));

const { EmailDomainSettings } = await import("./email-domain");

afterEach(() => document.body.replaceChildren());

/** A lookup that's already in, as React reads one without waiting. */
const settled = (value: OneClickDns | null) => Object.assign(Promise.resolve(value), { status: "fulfilled", value });

const waiting = (domain: string) => ({
  domain,
  address: `support@${domain}`,
  records: [
    { type: "CNAME" as const, name: `tuti._domainkey.${domain}`, value: `t-${domain}.dkim.tuti.email` },
    { type: "CNAME" as const, name: `rp.${domain}`, value: `t-${domain}.rp.tuti.email` },
  ],
  verified: false,
  sending: false,
  checkedAt: null,
  error: null,
  returnPathMissing: false,
  receivedAt: null,
});

test("each waiting domain's records offer its own one-click link, the first's and the others'", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const own = {
    included: true,
    domains: [waiting("acme.com"), waiting("news.acme.com")],
    senders: [],
    defaults: { default: null, conversations: null, changelog: null, feedback: null, signIn: null },
  };
  const oneClick = {
    "acme.com": settled({ provider: "Cloudflare", url: "https://dns.example/apply?domain=acme.com" }),
    "news.acme.com": settled({ provider: "Cloudflare", url: "https://dns.example/apply?domain=news.acme.com" }),
  };
  await act(async () => createRoot(box).render(h(EmailDomainSettings, { projectSlug: "acme", projectName: "Acme", own, supportAddress: "acme@tuti.email", oneClick })));
  for (const domain of ["acme.com", "news.acme.com"]) {
    const view = [...box.querySelectorAll("button")].find((button) => button.textContent === `View DNS records for ${domain}`)!;
    await act(async () => view.click());
    const dialog = [...document.querySelectorAll('[role="dialog"]')].find((open) => open.textContent?.includes(`DNS records for ${domain}`))!;
    const add = [...dialog.querySelectorAll("a")].find((link) => link.textContent === "Add with Cloudflare");
    expect(add?.getAttribute("href")).toBe(`https://dns.example/apply?domain=${domain}`);
  }
});
