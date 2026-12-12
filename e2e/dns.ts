/** Publishes a TXT record in the DNS fake the app looks records up in (see global-setup.ts). */
export async function publishTxt(name: string, value: string) {
  const response = await fetch(`${process.env.E2E_DNS_URL}/_fake/txt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, values: [value] }),
  });
  if (!response.ok) {
    throw new Error(`Couldn't publish the TXT record ${name} (${response.status})`);
  }
}

/** Points `domain`'s MX records at these mail servers in the DNS fake. */
export async function publishMx(domain: string, hosts: string[]) {
  const response = await fetch(`${process.env.E2E_DNS_URL}/_fake/mx`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: domain, hosts }),
  });
  if (!response.ok) {
    throw new Error(`Couldn't publish ${domain}'s MX records (${response.status})`);
  }
}

/** Cloudflare (the fake) got the certificate for a custom domain. */
export async function issueCertificate(hostname: string) {
  const response = await fetch(`${process.env.E2E_CLOUDFLARE_URL}/_fake/certificate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ hostname, status: "active" }),
  });
  if (!response.ok) {
    throw new Error(`Couldn't issue the certificate for ${hostname} (${response.status})`);
  }
}

/** Points a CNAME at `name` to `target` in the DNS fake. */
export async function publishCname(name: string, target: string) {
  const response = await fetch(`${process.env.E2E_DNS_URL}/_fake/cname`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, target }),
  });
  if (!response.ok) {
    throw new Error(`Couldn't publish the CNAME ${name} (${response.status})`);
  }
}
