/**
 * A whole address typed or pasted in a sender's "Sender email" field (the part before the @): split into that part and
 * its domain once what follows the last @ is one of the verified `domains`. While typing (`final` false) only when no
 * other verified domain starts with it, so `hello@example.co` waits while `example.com` is verified too; on leaving the
 * field (`final` true) on any match. Null: keep the text as it is, for the field's own check to refuse.
 */
export function splitSenderAddress(value: string, domains: readonly string[], final: boolean): { local: string; domain: string } | null {
  const at = value.lastIndexOf("@");
  if (at < 0) {
    return null;
  }
  const domain = value.slice(at + 1).trim().toLowerCase();
  if (!domains.includes(domain) || (!final && domains.some((other) => other !== domain && other.startsWith(domain)))) {
    return null;
  }
  return { local: value.slice(0, at), domain };
}
