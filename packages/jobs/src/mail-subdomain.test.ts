import { log } from "@tuti/shared";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { MAX_MAIL_NAME, oldFormRefused, projectAddress } from "./mail-subdomain";

/** Projects' addresses on the host, `<name>@<SUPPORT_EMAIL_DOMAIN>` (docs/plan.md, Email providers, EP7). */

const DOMAIN = "tuti.email";
const TOKEN = "a".repeat(32);
const longest = "a".repeat(MAX_MAIL_NAME);

beforeEach(() => vi.stubEnv("PROJECT_EMAIL_ON_HOST", "true"));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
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

test("with a sender that can't send from subdomains of the host, a project left on the old form is refused and logged; one on the new form isn't", () => {
  const error = vi.spyOn(log, "error").mockImplementation(() => {});
  expect(oldFormRefused("project-1", `${longest}b`, { subdomains: false })).toContain("can't be sent from on this server");
  expect(error).toHaveBeenCalledWith(expect.stringContaining("refused"), { projectId: "project-1", name: `${longest}b` });
  error.mockClear();
  expect(oldFormRefused("project-2", longest, { subdomains: false })).toBeNull();
  // A sender that can send the old form (SES, the server's own SMTP) sends it.
  expect(oldFormRefused("project-1", `${longest}b`, { subdomains: true })).toBeNull();
  // Asked by a page (will replies be emailed?): the same answer, not logged.
  expect(oldFormRefused("project-1", `${longest}b`, { subdomains: false, quiet: true })).toContain("can't be sent from on this server");
  expect(error).not.toHaveBeenCalled();
});
