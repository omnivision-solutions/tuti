/**
 * Which provider sends projects' email (docs/plan.md, Email providers): `PROJECT_EMAIL_PROVIDERS` lists those a server
 * has set up, each with its keys and an SMTP login of its own under its name (`SES_*`), and `PROJECT_EMAIL_SENDER`
 * names the one that sends (unset: the only one listed). A server with one still needs `SMTP_HOST`, for its own email. With none listed, projects' email goes over Tuti's own
 * `SMTP_*`, with no tenants, own domains or events. Tuti's own email (sign-in codes, invites, billing) is always `SMTP_*`.
 */
const SETTINGS = {
  ses: ["SES_REGION", "SES_ACCESS_KEY_ID", "SES_SECRET_ACCESS_KEY", "SES_CONFIGURATION_SET", "SES_EVENTS_TOPIC_ARN", "SES_SMTP_HOST", "SES_SMTP_USERNAME", "SES_SMTP_PASSWORD"],
} as const;

export type ProjectEmailProvider = keyof typeof SETTINGS;

const NAMES = Object.keys(SETTINGS) as ProjectEmailProvider[];

/** Amazon SES's tenants are named `<configuration set>-<project id>` (25 characters), and SES allows 64. */
const MAX_CONFIGURATION_SET_LENGTH = 38;

const names = (value: string | undefined) => [...new Set((value ?? "").split(",").map((name) => name.trim().toLowerCase()).filter(Boolean))];

/** The providers this server has set up: those `PROJECT_EMAIL_PROVIDERS` lists. */
export function projectEmailProviders(): ProjectEmailProvider[] {
  return NAMES.filter((name) => names(process.env.PROJECT_EMAIL_PROVIDERS).includes(name));
}

/** The one that sends projects' email, or null: none listed, so it goes over `SMTP_*`. */
export function projectEmailSender(): ProjectEmailProvider | null {
  const listed = projectEmailProviders();
  const named = process.env.PROJECT_EMAIL_SENDER?.trim().toLowerCase();
  return (named ? listed.find((name) => name === named) : listed[0]) ?? null;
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
  if (listed.includes("ses") && env.SES_CONFIGURATION_SET!.length > MAX_CONFIGURATION_SET_LENGTH) {
    throw new Error(`SES_CONFIGURATION_SET can be ${MAX_CONFIGURATION_SET_LENGTH} characters at most: projects' tenants are named after it`);
  }
}
