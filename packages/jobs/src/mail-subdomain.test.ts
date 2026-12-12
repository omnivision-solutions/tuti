import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { MAX_MAIL_NAME, projectAddress } from "./mail-subdomain";

/** Projects' addresses on the host, `<name>@<SUPPORT_EMAIL_DOMAIN>` (docs/plan.md, Email providers, EP7). */

const DOMAIN = "tuti.email";
const TOKEN = "a".repeat(32);
const longest = "a".repeat(MAX_MAIL_NAME);

beforeEach(() => vi.stubEnv("PROJECT_EMAIL_ON_HOST", "true"));
afterEach(() => {
  vi.unstubAllEnvs();
});

test("the longest name given has its reply address within the 64 characters a local part may have; a longer or reserved one keeps the old form", () => {
  const reply = projectAddress(longest, DOMAIN, TOKEN);
  expect(reply).toBe(`${longest}+${TOKEN}@${DOMAIN}`);
  expect(reply.split("@")[0]).toHaveLength(64);
  expect(projectAddress(longest, DOMAIN)).toBe(`${longest}@${DOMAIN}`);
  // Given before names were cut: the old form, whose local part is support's.
  expect(projectAddress(`${longest}b`, DOMAIN, TOKEN)).toBe(`support+${TOKEN}@${longest}b.${DOMAIN}`);
  expect(projectAddress("abuse", DOMAIN)).toBe(`support@abuse.${DOMAIN}`);
  // Off (the default): every project's old address, as before.
  vi.stubEnv("PROJECT_EMAIL_ON_HOST", "");
  expect(projectAddress(longest, DOMAIN, TOKEN)).toBe(`support+${TOKEN}@${longest}.${DOMAIN}`);
});
