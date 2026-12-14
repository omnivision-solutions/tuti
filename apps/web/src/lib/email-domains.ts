/** Settings → Inbox › Email's domains to look up one-click DNS for: each still waiting for its records, on the plan. */
export const waitingEmailDomains = (own: { included: boolean; domains: { domain: string; verified: boolean }[] } | null | undefined) =>
  own?.included ? own.domains.filter((domain) => !domain.verified).map((domain) => domain.domain) : [];
