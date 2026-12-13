/**
 * Looking DNS records up from a DNS-over-HTTPS resolver (DNS_LOOKUP_URL, Cloudflare's by default): fresh answers right
 * after someone adds a record, whatever this server's own resolver has kept. Tests point DNS_LOOKUP_URL at the DNS fake
 * (`@tuti/testkit`). Each throws when the resolver can't be asked, or gives no clear answer.
 */

const TYPES = { CNAME: 5, TXT: 16, MX: 15 } as const;

/** The answers of `type` at `name`; a TXT or MX lookup follows a CNAME at `name` to where it leads. */
async function lookUp(name: string, type: keyof typeof TYPES): Promise<string[]> {
  const url = new URL(process.env.DNS_LOOKUP_URL || "https://cloudflare-dns.com/dns-query");
  url.searchParams.set("name", name);
  url.searchParams.set("type", type);
  const response = await fetch(url, { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(5_000) });
  if (!response.ok) {
    throw new Error(`DNS lookup answered ${response.status}`);
  }
  const { Status, Answer } = (await response.json()) as { Status: number; Answer?: { type: number; data: string }[] };
  // 3 is NXDOMAIN: no such name, so no records (yet).
  if (Status !== 0 && Status !== 3) {
    throw new Error(`DNS lookup failed (status ${Status})`);
  }
  return (Answer ?? []).filter((answer) => answer.type === TYPES[type]).map((answer) => answer.data);
}

/** The TXT records at `name`, each with its strings joined. */
export async function txtRecords(name: string): Promise<string[]> {
  return (await lookUp(name, "TXT")).map((data) => {
    // Quoted strings ("a" "b" is "ab"), as Cloudflare answers; some resolvers leave the quotes out.
    const parts = [...data.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((part) => part[1]!.replace(/\\(.)/g, "$1"));
    return parts.length > 0 ? parts.join("") : data;
  });
}

/** The mail servers `domain`'s MX records name ("10 aspmx.l.google.com." is aspmx.l.google.com), lowercase. */
export async function mxHosts(domain: string): Promise<string[]> {
  return (await lookUp(domain, "MX")).map((data) => data.split(/\s+/).at(-1)!.replace(/\.$/, "").toLowerCase()).filter(Boolean);
}

/** Where a CNAME at `name` leads, lowercase and without the final dot; none where `name` has no CNAME. */
export async function cnameTargets(name: string): Promise<string[]> {
  return (await lookUp(name, "CNAME")).map((data) => data.replace(/\.$/, "").toLowerCase());
}
