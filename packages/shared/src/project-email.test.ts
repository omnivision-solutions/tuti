import { generateKeyPairSync } from "node:crypto";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { assertProjectEmailSettings, projectEmailDkimKey, projectEmailOnHost, projectEmailProviders, projectEmailSender, senderSendsFromSubdomains } from "./project-email";
import { ses } from "./ses";

/** Amazon SES fully set: its keys and its own SMTP login. */
const SES = {
  SES_REGION: "us-east-1",
  SES_ACCESS_KEY_ID: "key",
  SES_SECRET_ACCESS_KEY: "secret",
  SES_CONFIGURATION_SET: "tuti-support",
  SES_EVENTS_TOPIC_ARN: "arn:aws:sns:us-east-1:000000000000:tuti-ses-events",
  SES_SMTP_HOST: "email-smtp.us-east-1.amazonaws.com",
  SES_SMTP_USERNAME: "smtp-user",
  SES_SMTP_PASSWORD: "smtp-password",
};
/** The server's own mail server and the host projects' addresses are on, which one with a provider needs too. */
const OWN = { SMTP_HOST: "smtp.example.com", SUPPORT_EMAIL_DOMAIN: "tuti.email" };
const set = (env: Record<string, string>) => {
  for (const [name, value] of Object.entries(env)) {
    vi.stubEnv(name, value);
  }
};
// Whatever a local .env holds: nothing listed, nothing set.
beforeEach(() => set({ ...OWN, PROJECT_EMAIL_PROVIDERS: "", PROJECT_EMAIL_SENDER: "", PROJECT_EMAIL_DKIM_KEY: "", PROJECT_EMAIL_ON_HOST: "", ...Object.fromEntries(Object.keys(SES).map((name) => [name, ""])) }));
afterEach(() => vi.unstubAllEnvs());

test("with no provider listed, projects' email has none: the server starts, and SES is off", () => {
  expect(() => assertProjectEmailSettings()).not.toThrow();
  expect(projectEmailProviders()).toEqual([]);
  expect(projectEmailSender()).toBeNull();
  expect(ses()).toBeNull();
});

test("a listed provider that is fully set sends projects' email, named as the sender or not", () => {
  set({ ...SES, PROJECT_EMAIL_PROVIDERS: " SES " });
  expect(() => assertProjectEmailSettings()).not.toThrow();
  expect(projectEmailSender()).toBe("ses");
  expect(ses()).toMatchObject({ configurationSet: "tuti-support", configurationSetArn: "arn:aws:ses:us-east-1:000000000000:configuration-set/tuti-support" });
  expect(ses()!.identityArn("tuti.email")).toBe("arn:aws:ses:us-east-1:000000000000:identity/tuti.email");

  set({ PROJECT_EMAIL_SENDER: "ses" });
  expect(() => assertProjectEmailSettings()).not.toThrow();
  expect(projectEmailSender()).toBe("ses");
});

test("a listed provider that isn't fully set stops the server, naming what's missing", () => {
  set({ ...SES, PROJECT_EMAIL_PROVIDERS: "ses", SES_SECRET_ACCESS_KEY: "", SES_SMTP_PASSWORD: "" });
  expect(() => assertProjectEmailSettings()).toThrow("missing SES_SECRET_ACCESS_KEY, SES_SMTP_PASSWORD");
});

test("a provider listed on a server with no mail server of its own, or no host for projects' addresses, stops it", () => {
  set({ ...SES, PROJECT_EMAIL_PROVIDERS: "ses", SMTP_HOST: "" });
  expect(() => assertProjectEmailSettings()).toThrow("SMTP_HOST isn't set");
  // So does one on a server whose projects have no address of their own: nothing would go through it.
  set({ ...OWN, SUPPORT_EMAIL_DOMAIN: "" });
  expect(() => assertProjectEmailSettings()).toThrow("SUPPORT_EMAIL_DOMAIN isn't set");
  // With none listed, a server without either starts as it always did.
  set({ ...Object.fromEntries(Object.keys(SES).map((name) => [name, ""])), PROJECT_EMAIL_PROVIDERS: "", SMTP_HOST: "" });
  expect(() => assertProjectEmailSettings()).not.toThrow();
});

test("a provider's settings without it listed stop the server: they'd be dropped quietly", () => {
  set(SES);
  expect(() => assertProjectEmailSettings()).toThrow("PROJECT_EMAIL_PROVIDERS doesn't list ses");
  // And SES stays off meanwhile, whatever is set.
  expect(ses()).toBeNull();

  set({ ...Object.fromEntries(Object.keys(SES).map((name) => [name, ""])), SES_REGION: "us-east-1" });
  expect(() => assertProjectEmailSettings()).toThrow("SES_REGION is set, but PROJECT_EMAIL_PROVIDERS doesn't list ses");
});

test("a sender that isn't listed, or a provider Tuti doesn't have, stops the server", () => {
  set({ PROJECT_EMAIL_SENDER: "ses" });
  expect(() => assertProjectEmailSettings()).toThrow("PROJECT_EMAIL_SENDER is ses, which PROJECT_EMAIL_PROVIDERS doesn't list");

  set({ ...SES, PROJECT_EMAIL_PROVIDERS: "ses, mailpigeon", PROJECT_EMAIL_SENDER: "" });
  expect(() => assertProjectEmailSettings()).toThrow("PROJECT_EMAIL_PROVIDERS lists mailpigeon");
});

test("a configuration set too long to name tenants after stops the server", () => {
  set({ ...SES, PROJECT_EMAIL_PROVIDERS: "ses", SES_CONFIGURATION_SET: "c".repeat(38) });
  expect(() => assertProjectEmailSettings()).not.toThrow();
  set({ SES_CONFIGURATION_SET: "c".repeat(39) });
  expect(() => assertProjectEmailSettings()).toThrow("38 characters at most");
});

test("the server's DKIM key: unset, the server starts (teams just can't add domains); set and unreadable, it doesn't", () => {
  set({ ...SES, PROJECT_EMAIL_PROVIDERS: "ses", PROJECT_EMAIL_DKIM_KEY: "" });
  expect(() => assertProjectEmailSettings()).not.toThrow();
  expect(projectEmailDkimKey()).toBeNull();

  const pem = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  set({ PROJECT_EMAIL_DKIM_KEY: pem });
  const key = projectEmailDkimKey()!;
  expect(key.record).toMatch(/^v=DKIM1; k=rsa; p=[A-Za-z0-9+/]+=*$/);
  // The same key with its line breaks written \n, or as its base64 alone (PKCS #8 or #1).
  set({ PROJECT_EMAIL_DKIM_KEY: pem.replace(/\n/g, "\\n") });
  expect(projectEmailDkimKey()).toEqual(key);
  set({ PROJECT_EMAIL_DKIM_KEY: pem.split("\n").filter((line) => line && !line.startsWith("-----")).join("") });
  expect(projectEmailDkimKey()).toEqual(key);
  set({ PROJECT_EMAIL_DKIM_KEY: key.privateKey });
  expect(projectEmailDkimKey()).toEqual(key);

  set({ PROJECT_EMAIL_DKIM_KEY: "-----BEGIN PRIVATE KEY-----\nnot a key\n-----END PRIVATE KEY-----" });
  expect(() => assertProjectEmailSettings()).toThrow("PROJECT_EMAIL_DKIM_KEY can't be read");
  set({ PROJECT_EMAIL_DKIM_KEY: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString() });
  expect(() => assertProjectEmailSettings()).toThrow("an RSA key of 1024 or 2048 bits");
});

test("projects' addresses on the host are off until set, and the setting is true or false, never a guess", () => {
  expect(projectEmailOnHost()).toBe(false);
  // SES and the server's own SMTP send the old addresses, on subdomains of the host, so neither needs it.
  set({ ...SES, PROJECT_EMAIL_PROVIDERS: "ses" });
  expect(() => assertProjectEmailSettings()).not.toThrow();
  expect(senderSendsFromSubdomains()).toBe(true);
  set({ PROJECT_EMAIL_ON_HOST: "true" });
  expect(() => assertProjectEmailSettings()).not.toThrow();
  expect(projectEmailOnHost()).toBe(true);
  set({ PROJECT_EMAIL_ON_HOST: "yes" });
  expect(() => assertProjectEmailSettings()).toThrow("PROJECT_EMAIL_ON_HOST is yes: it can be true or false");
});
