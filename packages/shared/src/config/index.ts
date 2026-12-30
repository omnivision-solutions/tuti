import { readFileSync } from "node:fs";

import { z } from "zod";

import { log } from "../log";
import { ai, AI_REPLACED } from "./ai";
import { autopilot, AUTOPILOT_REPLACED } from "./autopilot";
import { credits, CREDITS_REPLACED } from "./credits";
import { duplicates } from "./duplicates";
import { email, EMAIL_REPLACED } from "./email";
import { screenshots } from "./screenshots";
import { spam } from "./spam";
import { media, MEDIA_REPLACED } from "./media";
import { analytics, ANALYTICS_REPLACED } from "./analytics";
import { customDomains, CUSTOM_DOMAINS_REPLACED } from "./custom-domains";
import { disposableEmails } from "./disposable-emails";
import { ownPortal, OWN_PORTAL_REPLACED } from "./own-portal";
import { portal } from "./portal";

/**
 * The deployment's config file: a JSON file at TUTI_CONFIG (a path), mounted into the web app, the worker and the
 * marketing site alike. It holds what an operator tunes, by feature; secrets, and the addresses of the services Tuti
 * uses (database, mail, storage, AI provider), stay in env vars, and no value is read from both. Every key is optional: what the file leaves out is its default, defined here, beside its
 * feature. Without a file, every value is its default.
 *
 * One file per feature in this folder, each a section of the schema below, read as config().<section>. A new value is a
 * new key in its section, with its default and description: the JSON Schema (`pnpm test -u` rewrites
 * tuti.config.schema.json) and docs/self-hosting.md's table follow from it.
 *
 * A section this release doesn't know is ignored, with a warning: an upgrade adds a new section's keys to the file first,
 * while the previous release still runs, then removes the env vars the section replaced. Keys inside a known section are
 * checked strictly, so a typo there stops start-up.
 */
export const configSchema = z.object({
  $schema: z.string().optional(),
  media,
  ai,
  autopilot,
  ownPortal,
  portal,
  customDomains,
  analytics,
  credits,
  duplicates,
  email,
  screenshots,
  spam,
  disposableEmails,
});

export type Config = z.output<typeof configSchema>;
export { DEFAULT_IMAGE_MODEL } from "./ai";
export { DEFAULT_PER_DAY, DEFAULT_PER_SECOND } from "./email";

/** Env vars a section replaced, with their keys: one still set is a server not yet moved over. */
export const CONFIG_REPLACED: Record<string, string> = {
  ...MEDIA_REPLACED,
  ...AI_REPLACED,
  ...AUTOPILOT_REPLACED,
  ...OWN_PORTAL_REPLACED,
  ...CUSTOM_DOMAINS_REPLACED,
  ...ANALYTICS_REPLACED,
  ...CREDITS_REPLACED,
};

let loaded: { path: string; config: Config } | null = null;

/** This server's config: the file's values, each one it leaves out its default. Throws, naming the problem, on a file that can't be read or isn't valid. */
export function config(): Config {
  const path: string = process.env.TUTI_CONFIG?.trim() ?? "";
  const current = loaded?.path === path ? loaded : (loaded = { path, config: read(path) });
  return current.config;
}

function read(path: string): Config {
  if (!path) {
    return configSchema.parse({});
  }
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(`TUTI_CONFIG (${path}) can't be read: ${(error as Error).message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new Error(`TUTI_CONFIG (${path}) isn't JSON: ${(error as Error).message}`);
  }
  const unknown = json && typeof json === "object" ? Object.keys(json).filter((key) => !Object.hasOwn(configSchema.shape, key)) : [];
  if (unknown.length > 0) {
    log.warn(`TUTI_CONFIG (${path}) has sections this release doesn't know, ignored: ${unknown.join(", ")} (a newer release's, or a typo)`);
  }
  const parsed = configSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`TUTI_CONFIG (${path}) isn't valid:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

/** At start-up, on the web app and the worker: a bad file, or a variable the file replaced still set, stops it. */
export function checkConfig(): void {
  const replaced = Object.keys(CONFIG_REPLACED).filter((name) => process.env[name]?.trim());
  if (replaced.length > 0) {
    throw new Error(`Set in the config file (TUTI_CONFIG) now, not in env vars: ${replaced.map((name) => `${name} → ${CONFIG_REPLACED[name]}`).join(", ")}`);
  }
  const old = EMAIL_REPLACED.filter((key) => config().email[key] !== undefined);
  if (old.length > 0) {
    log.warn(`TUTI_CONFIG sets ${old.map((key) => `email.${key}`).join(" and ")}, replaced by the sending provider's section (email.ses, email.smtp): they're changelog emails' limits until it's set`);
  }
  log.info(`Config: ${process.env.TUTI_CONFIG?.trim() || "no TUTI_CONFIG file, every default"}`);
}

type JsonSchema = { type?: string; description?: string; default?: unknown; properties?: Record<string, JsonSchema> };

/** docs/self-hosting.md's table of every key, its default and what it's for (a test keeps the two in step). */
export function configTable(): string {
  const rows: string[] = [];
  const walk = (schema: JsonSchema, path: string[]) => {
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (key === "$schema") {
        continue;
      }
      if (child.type === "object") {
        walk(child, [...path, key]);
      } else {
        rows.push(`| \`${[...path, key].join(".")}\` | ${child.default === undefined ? "none" : `\`${JSON.stringify(child.default)}\``} | ${child.description ?? ""} |`);
      }
    }
  };
  walk(z.toJSONSchema(configSchema, { io: "input" }) as JsonSchema, []);
  return ["| Key | Default | |", "|---|---|---|", ...rows].join("\n");
}
