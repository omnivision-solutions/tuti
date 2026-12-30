// Refreshes packages/shared/src/disposable-domains.json from the disposable-email-domains project's list (CC0): domains
// where anyone gets a throwaway inbox. It leaves out free mail and privacy relays (duck.com, SimpleLogin), which are real
// inboxes. Run by the weekly dependency update (.github/prompts/weekly-dependencies.md): `node scripts/disposable-domains.mjs`.
import { writeFileSync } from "node:fs";

const SOURCE = "https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/main/disposable_email_blocklist.conf";
const OUT = new URL("../packages/shared/src/disposable-domains.json", import.meta.url);
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

const response = await fetch(SOURCE);
if (!response.ok) throw new Error(`${SOURCE}: ${response.status}`);
const lines = (await response.text()).split("\n").map((line) => line.trim().toLowerCase()).filter((line) => line && !line.startsWith("#"));
const bad = lines.filter((line) => !DOMAIN.test(line));
if (bad.length > 0) throw new Error(`Not domains: ${bad.slice(0, 5).join(", ")}`);
// A list that shrank by half is a broken download, not a cleanup.
if (lines.length < 5000) throw new Error(`Only ${lines.length} domains`);
const domains = [...new Set(lines)].sort();
writeFileSync(OUT, `${JSON.stringify(domains, null, 2)}\n`);
console.log(`${domains.length} disposable domains`);
