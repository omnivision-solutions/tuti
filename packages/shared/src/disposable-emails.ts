import { domainToASCII } from "node:url";

import { config } from "./config";
import { log } from "./log";
import listed from "./disposable-domains.json";

/** Domains where anyone gets a throwaway inbox (scripts/disposable-domains.mjs refreshes the list). */
const DISPOSABLE = new Set<string>(listed);

/** How long DeBounce's answer about a domain is kept, and how long it may take before the address is let through. */
const KEEP_MS = 30 * 24 * 60 * 60_000;
const TIMEOUT_MS = 2_000;
const KEPT_DOMAINS = 10_000;

// ponytail: kept per process (web and worker each ask once); a table shared by all once checks run often enough to matter.
const asked = new Map<string, { until: number; disposable: Promise<boolean> }>();

/** The domain of an address, lowercase and in its ASCII form (灵.cc is xn--5nx.cc, as the list has it); the address itself when it has no @. */
function domainOf(address: string) {
  const domain = address.slice(address.lastIndexOf("@") + 1).trim().toLowerCase();
  // No domain name is longer (and every step below stays small).
  if (domain.length > 253) return "";
  // The trailing dot after: the conversion turns other full stops (。) into ".".
  const ascii = domainToASCII(domain) || domain;
  let end = ascii.length;
  while (end > 0 && ascii[end - 1] === ".") end--;
  return ascii.slice(0, end);
}

/** Whether the list has the address's domain, or a domain above it (x.mailinator.com is mailinator.com's). */
export function listedDisposable(address: string): boolean {
  const labels = domainOf(address).split(".");
  for (let i = 0; i < labels.length - 1; i++) {
    if (DISPOSABLE.has(labels.slice(i).join("."))) return true;
  }
  return false;
}

/** DeBounce's free check (`DEBOUNCE_URL`, else its own), sent the domain only. False when it fails or is slow: never a reason to turn someone away. */
async function askDeBounce(domain: string): Promise<boolean> {
  const base = (process.env.DEBOUNCE_URL?.trim() || "https://disposable.debounce.io").replace(/\/+$/, "");
  try {
    // A timer of its own, not AbortSignal.timeout: the same clock as the rest of the process.
    const slow = new AbortController();
    const timer = setTimeout(() => slow.abort(new Error(`no answer in ${TIMEOUT_MS} ms`)), TIMEOUT_MS);
    try {
      const response = await fetch(`${base}/?email=${encodeURIComponent(domain)}`, { signal: slow.signal });
      if (!response.ok) throw new Error(`status ${response.status}`);
      // A string, "true" or "false". Read within the limit too: a body can stall after its headers.
      const { disposable } = (await response.json()) as { disposable?: unknown };
      return disposable === "true" || disposable === true;
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    log.warn("DeBounce's disposable check didn't answer", { error, domain });
    throw error;
  }
}

/**
 * Whether an address (or a bare domain) is at a disposable domain: the list's, then, where the config file's
 * `disposableEmails.debounce` is on, DeBounce's answer, asked once a month per domain in this process. An unanswered ask is false and
 * not kept, so the next one asks again.
 */
export async function isDisposableEmail(address: string): Promise<boolean> {
  if (listedDisposable(address)) return true;
  const domain = domainOf(address);
  if (!config().disposableEmails.debounce || !domain.includes(".")) return false;
  const now = Date.now();
  const kept = asked.get(domain);
  if (kept && kept.until > now) return kept.disposable;
  if (asked.size >= KEPT_DOMAINS) asked.delete(asked.keys().next().value!);
  const disposable = askDeBounce(domain).catch(() => {
    asked.delete(domain);
    return false;
  });
  asked.set(domain, { until: now + KEEP_MS, disposable });
  return disposable;
}

/** Whether this server refuses to create projects for an account with this address (`disposableEmails.blockProjects`). */
export const refusesProjects = async (address: string) => config().disposableEmails.blockProjects && (await isDisposableEmail(address));

/** What Create project says when it refuses one. */
export const DISPOSABLE_REFUSED = "Projects need your own email address, not a disposable one. Sign out and sign up with it.";
