import { createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";

/**
 * Which provider sends projects' email (docs/plan.md, Email providers): `PROJECT_EMAIL_PROVIDERS` lists those a server
 * has set up, each with its keys under its name (`SES_*`, `POSTSHIBA_*`), and `PROJECT_EMAIL_SENDER`
 * names the one that sends (unset: the only one listed; with several listed it must be named). A server with one still needs `SMTP_HOST`, for its own email. With none listed, projects' email goes over Tuti's own
 * `SMTP_*`, with no tenants, own domains or events. Tuti's own email (sign-in codes, invites, billing) is always `SMTP_*`.
 */
const SETTINGS = {
  ses: ["SES_REGION", "SES_ACCESS_KEY_ID", "SES_SECRET_ACCESS_KEY", "SES_CONFIGURATION_SET", "SES_EVENTS_TOPIC_ARN"],
  postshiba: ["POSTSHIBA_API_KEY", "POSTSHIBA_TEAM_ID", "POSTSHIBA_CLUSTER_ID", "POSTSHIBA_WEBHOOK_SECRET"],
} as const;

export type ProjectEmailProvider = keyof typeof SETTINGS;

/**
 * Whether a provider sends from any subdomain of a host it has verified, so from projects' old addresses
 * (`support@<name>.<SUPPORT_EMAIL_DOMAIN>`). PostShiba verifies exact hosts only: listing one that can't needs
 * `PROJECT_EMAIL_ON_HOST` (EP7).
 */
const SENDS_FROM_SUBDOMAINS: Record<ProjectEmailProvider, boolean> = { ses: true, postshiba: false };

const NAMES = Object.keys(SETTINGS) as ProjectEmailProvider[];

/** Amazon SES's tenants are named `<configuration set>_<project id>` (25 characters), and SES allows 64. */
const MAX_CONFIGURATION_SET_LENGTH = 38;

const names = (value: string | undefined) => [...new Set((value ?? "").split(",").map((name) => name.trim().toLowerCase()).filter(Boolean))];

/** The providers this server has set up: those `PROJECT_EMAIL_PROVIDERS` lists. */
export function projectEmailProviders(): ProjectEmailProvider[] {
  return NAMES.filter((name) => names(process.env.PROJECT_EMAIL_PROVIDERS).includes(name));
}

/**
 * Where projects' mail comes in (docs/plan.md, Email providers, EP12): `PROJECT_EMAIL_RECEIVER`, one of those listed, with
 * its receiving settings (RECEIVING). `ses` is Amazon SES's receiving Lambda, which makes the signed POST to
 * `/api/inbound/email` (no settings of its own); `postshiba` is PostShiba's own webhook. Null where it's unset: mail comes in
 * by that signed POST, from whichever receiver makes it (the worker's own receiver too). The signed POST stays open beside
 * either, so mail to old addresses keeps arriving through whichever receiver their wildcard MX leads to.
 */
const RECEIVING = { ses: [], postshiba: ["POSTSHIBA_INBOUND_SECRET"] } as const;

export type ProjectEmailReceiver = keyof typeof RECEIVING;

export function projectEmailReceiver(): ProjectEmailReceiver | null {
  const named = process.env.PROJECT_EMAIL_RECEIVER?.trim().toLowerCase();
  return named && named in RECEIVING && projectEmailProviders().includes(named as ProjectEmailProvider) ? (named as ProjectEmailReceiver) : null;
}

/** The one that sends projects' email, or null: none listed, so it goes over `SMTP_*`. */
export function projectEmailSender(): ProjectEmailProvider | null {
  const listed = projectEmailProviders();
  const named = process.env.PROJECT_EMAIL_SENDER?.trim().toLowerCase();
  return (named ? listed.find((name) => name === named) : listed[0]) ?? null;
}

/**
 * Whether projects send from `<name>@<SUPPORT_EMAIL_DOMAIN>` and take replies at `<name>+<token>@…` (EP7), rather than
 * `support@<name>.<SUPPORT_EMAIL_DOMAIN>`: `PROJECT_EMAIL_ON_HOST=true`, once the host has its own records (its MX, and
 * its sending verified: docs/support-email.md).
 */
export function projectEmailOnHost(): boolean {
  return process.env.PROJECT_EMAIL_ON_HOST?.trim() === "true";
}

/** Whether the sender can send from projects' old addresses, on subdomains of the host: Tuti's own SMTP_* can. */
export function senderSendsFromSubdomains(): boolean {
  const sender = projectEmailSender();
  return !sender || SENDS_FROM_SUBDOMAINS[sender];
}

/** On startup: a provider half set, set but not listed, or a sender that isn't listed is a mistake, never "off". */
export function assertProjectEmailSettings() {
  const env = process.env;
  const unknown = names(env.PROJECT_EMAIL_PROVIDERS).filter((name) => !NAMES.includes(name as ProjectEmailProvider));
  if (unknown.length > 0) {
    throw new Error(`PROJECT_EMAIL_PROVIDERS lists ${unknown.join(", ")}: it can list ${NAMES.join(", ")}`);
  }
  const listed = projectEmailProviders();
  for (const name of NAMES) {
    const missing = SETTINGS[name].filter((setting) => !env[setting]);
    if (listed.includes(name) && missing.length > 0) {
      throw new Error(`PROJECT_EMAIL_PROVIDERS lists ${name}, which needs all of ${SETTINGS[name].join(", ")}: missing ${missing.join(", ")}`);
    }
    // Set and not listed would be dropped quietly: projects' email would go over SMTP_*, under no tenant.
    const set = SETTINGS[name].filter((setting) => env[setting]);
    if (!listed.includes(name) && set.length > 0) {
      throw new Error(`${set.join(", ")} ${set.length === 1 ? "is" : "are"} set, but PROJECT_EMAIL_PROVIDERS doesn't list ${name}: list it, or unset them`);
    }
  }
  // Without SMTP_HOST a server sends no email at all, a provider's included: it only writes them to its log.
  if (listed.length > 0 && !env.SMTP_HOST) {
    throw new Error(`PROJECT_EMAIL_PROVIDERS lists ${listed.join(", ")}, but SMTP_HOST isn't set: Tuti's own email needs it, and without it no email is sent`);
  }
  // Without SUPPORT_EMAIL_DOMAIN a project has no address of its own: its email is Tuti's, from EMAIL_FROM, and a provider goes unused.
  if (listed.length > 0 && !env.SUPPORT_EMAIL_DOMAIN?.trim()) {
    throw new Error(`PROJECT_EMAIL_PROVIDERS lists ${listed.join(", ")}, but SUPPORT_EMAIL_DOMAIN isn't set: projects have no address to send from, so nothing would go through it`);
  }
  const named = env.PROJECT_EMAIL_SENDER?.trim().toLowerCase();
  if (named && !listed.some((name) => name === named)) {
    throw new Error(`PROJECT_EMAIL_SENDER is ${named}, which PROJECT_EMAIL_PROVIDERS doesn't list`);
  }
  // Nothing changes over on its own: with several listed, which one sends is never the list's order.
  if (!named && listed.length > 1) {
    throw new Error(`PROJECT_EMAIL_PROVIDERS lists ${listed.join(", ")}: set PROJECT_EMAIL_SENDER to the one that sends`);
  }
  // The receiver: a provider listed (so fully set), with its receiving settings; those set for another are a mistake too.
  const receiver = env.PROJECT_EMAIL_RECEIVER?.trim().toLowerCase();
  if (receiver && !(receiver in RECEIVING)) {
    throw new Error(`PROJECT_EMAIL_RECEIVER is ${receiver}: it can be ${Object.keys(RECEIVING).join(", ")}, or unset (mail comes in by the signed POST to /api/inbound/email)`);
  }
  if (receiver && !listed.some((name) => name === receiver)) {
    throw new Error(`PROJECT_EMAIL_RECEIVER is ${receiver}, which PROJECT_EMAIL_PROVIDERS doesn't list`);
  }
  for (const [name, settings] of Object.entries(RECEIVING)) {
    const set = settings.filter((setting) => env[setting]);
    if (receiver === name && set.length < settings.length) {
      throw new Error(`PROJECT_EMAIL_RECEIVER is ${name}, which needs ${settings.join(", ")}`);
    }
    if (receiver !== name && set.length > 0) {
      throw new Error(`${set.join(", ")} ${set.length === 1 ? "is" : "are"} set, but PROJECT_EMAIL_RECEIVER isn't ${name}: set it, or unset them`);
    }
  }
  // Unset, teams can't add domains (setEmailDomain says why) and the server runs on; set and unreadable is a mistake.
  if (env.PROJECT_EMAIL_DKIM_KEY?.trim()) {
    projectEmailDkimKey();
  }
  const onHost = env.PROJECT_EMAIL_ON_HOST?.trim();
  if (onHost && onHost !== "true" && onHost !== "false") {
    throw new Error(`PROJECT_EMAIL_ON_HOST is ${onHost}: it can be true or false`);
  }
  const hostOnly = listed.filter((name) => !SENDS_FROM_SUBDOMAINS[name]);
  if (hostOnly.length > 0 && !projectEmailOnHost()) {
    throw new Error(`PROJECT_EMAIL_PROVIDERS lists ${hostOnly.join(", ")}, which can't send from projects' old addresses: set PROJECT_EMAIL_ON_HOST=true, once the host's own records are in (docs/support-email.md)`);
  }
  if (listed.includes("ses") && env.SES_CONFIGURATION_SET!.length > MAX_CONFIGURATION_SET_LENGTH) {
    throw new Error(`SES_CONFIGURATION_SET can be ${MAX_CONFIGURATION_SET_LENGTH} characters at most: projects' tenants are named after it`);
  }
}

/** The DKIM selector teams' domains sign under: their record is `tuti._domainkey.<domain>` on every server. */
export const DKIM_SELECTOR = "tuti";

/**
 * The server's DKIM key for teams' domains (docs/plan.md, Email providers, EP3): `PROJECT_EMAIL_DKIM_KEY`, an RSA key
 * of 1024 or 2048 bits (what Amazon SES takes), as PEM (its line breaks may be written `\n`) or its base64 alone. Its
 * private half is given to the provider with every domain; `record` is the TXT the operator publishes at
 * `*.dkim.<SUPPORT_EMAIL_DOMAIN>`, which every team's record leads to. Null where it isn't set; throws where it can't be read.
 */
export function projectEmailDkimKey(): { privateKey: string; record: string } | null {
  const value = process.env.PROJECT_EMAIL_DKIM_KEY?.trim().replace(/\\n/g, "\n");
  if (!value) {
    return null;
  }
  let key: KeyObject;
  try {
    key = value.includes("-----BEGIN")
      ? createPrivateKey(value)
      : (() => {
          const der = Buffer.from(value.replace(/\s/g, ""), "base64");
          try {
            return createPrivateKey({ key: der, format: "der", type: "pkcs8" });
          } catch {
            return createPrivateKey({ key: der, format: "der", type: "pkcs1" });
          }
        })();
  } catch (error) {
    throw new Error(`PROJECT_EMAIL_DKIM_KEY can't be read as a private key: ${String(error)}`);
  }
  const bits = key.asymmetricKeyDetails?.modulusLength;
  if (key.asymmetricKeyType !== "rsa" || (bits !== 1024 && bits !== 2048)) {
    throw new Error(`PROJECT_EMAIL_DKIM_KEY must be an RSA key of 1024 or 2048 bits: it's ${key.asymmetricKeyType}${bits ? ` of ${bits} bits` : ""}`);
  }
  return {
    // PKCS #1, as Amazon SES's steps for a key of one's own export it (without the PEM's lines around it).
    privateKey: key.export({ type: "pkcs1", format: "der" }).toString("base64"),
    record: `v=DKIM1; k=rsa; p=${createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64")}`,
  };
}

/**
 * The two CNAMEs a team adds for a domain with this token (EP3): its DKIM record and its return path, each leading into
 * the server's own mail host (`host`, SUPPORT_EMAIL_DOMAIN), never to a provider, so they outlive a change of provider.
 */
export function ownDomainRecords(domain: string, token: string, host: string): { type: "CNAME"; name: string; value: string }[] {
  return [
    { type: "CNAME", name: `${DKIM_SELECTOR}._domainkey.${domain}`, value: `${token}.dkim.${host}` },
    { type: "CNAME", name: `rp.${domain}`, value: `${token}.rp.${host}` },
  ];
}
