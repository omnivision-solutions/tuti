import { prisma } from "@tuti/db";
import { lockProject } from "@tuti/jobs";
import { z } from "zod";

import { atHelp, destinationKey, helpCenterPage, MAX_REDIRECTS, redirectFrom, redirectTo } from "@/lib/portal-redirects";

import { portalUrl } from "@/lib/hosts";
import { splitLanguage } from "@/lib/language-addresses";

import { portalAddress } from "../custom-domains";
import { helpCenterSlugs, shownReferences } from "../docs-queries";
import { portalLanguages } from "../portal-language";
import { forgetRedirects } from "../portal-redirects";
import { projectSlug } from "./read";
import { defineOperation, OperationError } from "./define";

/** Settings → Address → Old addresses (lib/portal-redirects.ts): old addresses on the portal sent on to new ones (proxy.ts). */

const view = { id: true, from: true, to: true } as const;

/**
 * Which of the rules' addresses (`from`) are hidden: one of the help center's pages is there (since it moved to /help), so the
 * proxy serves the page and never follows the rule. As the proxy reads it: under a live language's prefix, the path without it
 * (/de/help/billing: /help/billing's page). Every slug the rules name is looked up at once, whatever their number.
 */
async function hiddenRules(projectId: string): Promise<(rules: string[]) => Promise<Set<string>>> {
  const [slug, languages] = await Promise.all([projectSlug(projectId), portalLanguages(projectId)]);
  return async (rules) => {
    const decide = (isPage: (name: string) => boolean, isReference: (name: string) => boolean) =>
      Promise.all(
        rules.map((from) => {
          const split = splitLanguage(from);
          const path = split && languages.live.includes(split.code) ? split.path : from;
          return helpCenterPage(path, async (name) => isPage(name), async (name) => isReference(name));
        }),
      );
    // First only to hear which slugs they ask about, then with the answers.
    const pages = new Set<string>();
    const references = new Set<string>();
    await decide(
      (name) => !pages.add(name),
      (name) => !references.add(name),
    );
    const [found, shown] = await Promise.all([helpCenterSlugs(slug, [...pages]), shownReferences(slug, [...references])]);
    const hidden = await decide(
      (name) => found.has(name),
      (name) => shown.has(name),
    );
    return new Set(rules.filter((_, index) => hidden[index]));
  };
}

/** `to` as a path of the portal when it's a whole address under one of the portal's `addresses`. */
function onPortal(to: string, addresses: string[]): string {
  if (!URL.canParse(to)) {
    return to;
  }
  const target = new URL(to);
  for (const address of addresses) {
    const portal = new URL(address);
    const base = portal.pathname.replace(/\/$/, "");
    if (target.origin === portal.origin && (target.pathname === base || target.pathname.startsWith(`${base}/`) || !base)) {
      return `${target.pathname.slice(base.length) || "/"}${target.search}${target.hash}`;
    }
  }
  return to;
}

const redirectOutput = z
  .object({
    id: z.string().describe("The redirect's id").meta({ examples: ["cm3redirect0001"] }),
    from: z.string().describe("The old address: a path of the portal, lowercase").meta({ examples: ["/hc/en-us/articles/123-billing"] }),
    to: z.string().describe("Where requests for it are sent: a path of the portal, or a whole https address").meta({ examples: ["/help/billing"] }),
    hidden: z
      .literal(true)
      .optional()
      .describe("Set when one of the help center's pages is at `from` (since the help center moved to /help): the page shows there, not the redirect")
      .meta({ examples: [true] }),
  })
  .meta({ id: "Redirect", description: "An old address on the portal sent on to a new one" });

export const listRedirects = defineOperation({
  name: "redirects.list",
  title: "List redirects",
  summary: `List the portal's redirects, newest first (up to ${MAX_REDIRECTS}).`,
  method: "GET",
  path: "/redirects",
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z
    .object({
      redirects: z.array(redirectOutput).describe("Each redirect, newest first: it sends requests for `from` to `to`"),
      imported: z
        .number()
        .int()
        .describe("How many old addresses an import from another tool keeps besides (its articles' addresses in each language), not listed")
        .meta({ examples: [120] }),
    })
    .describe("The portal's redirects"),
  run: async ({ projectId }) => {
    const [rows, imported, hiddenOf] = await Promise.all([
      prisma.portalRedirect.findMany({ where: { projectId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: view }),
      prisma.importedRedirect.count({ where: { projectId } }),
      hiddenRules(projectId),
    ]);
    const hidden = await hiddenOf(rows.map((redirect) => redirect.from));
    const redirects = rows.map((redirect) => (hidden.has(redirect.from) ? { ...redirect, hidden: true as const } : redirect));
    return { redirects, imported };
  },
});

export const createRedirect = defineOperation({
  name: "redirects.create",
  title: "Create a redirect",
  summary: `Send an old address on the portal on to a new one. One rule per address (409 for a second), none to or from another rule's address (so they can't go round in circles), up to ${MAX_REDIRECTS}.`,
  method: "POST",
  path: "/redirects",
  scope: "write",
  access: "admin",
  errors: [409],
  input: z.object({
    from: z
      .string()
      .max(2000)
      .describe(
        "The old path (or a whole URL of the old site, whose path is taken), matched lowercase whatever the query. Not the portal's own addresses (sign-in, /api, /widget, …) or its home",
      )
      .meta({ examples: ["/hc/en-us/articles/123-billing"] }),
    to: z
      .string()
      .max(2000)
      .describe("A path of the portal or a whole https address, which gets the request's query unless it has its own")
      .meta({ examples: ["/help/billing"] }),
  }),
  output: z.object({ redirect: redirectOutput.describe("The redirect, as saved") }).describe("The new redirect"),
  example: { from: "/hc/en-us/articles/123-billing", to: "/help/billing" },
  run: async ({ projectId }, input) => {
    const from = redirectFrom(input.from);
    if ("error" in from) {
      throw new OperationError(400, "invalid_input", from.error);
    }
    // A whole address on this portal (its Tuti address, or its own) is a path of it: the checks below
    // then see where it goes, so it can't go round in circles. One at /docs is its /help address (atHelp).
    const slug = await projectSlug(projectId);
    const to = redirectTo(atHelp(onPortal(input.to.trim(), [portalUrl(slug), await portalAddress(slug)])));
    if ("error" in to) {
      throw new OperationError(400, "invalid_input", to.error);
    }
    // Where `to` goes, as rules match it (percent-encoded, dot segments resolved, no query or fragment).
    const target = destinationKey(to.to);
    if (target === from.from) {
      throw new OperationError(400, "invalid_input", "A redirect can't send an address to itself");
    }
    const redirect = await prisma.$transaction(async (tx) => {
      // One change at a time per project: the checks below hold for the rule that's added.
      await lockProject(tx, projectId);
      const rules = await tx.portalRedirect.findMany({ where: { projectId }, select: { from: true, to: true } });
      if (rules.some((rule) => rule.from === from.from)) {
        throw new OperationError(409, "conflict", `${from.from} already has a redirect. Delete it first to change where it goes`);
      }
      if (rules.length >= MAX_REDIRECTS) {
        throw new OperationError(400, "invalid_input", `Up to ${MAX_REDIRECTS} redirects. Delete some you no longer need first`);
      }
      // No chains: they'd be one rule too many at best, and round in circles at worst. A target at a hidden rule's address
      // is the help center's page there, which the proxy serves (it never follows that rule). A rule ending at `from` is
      // refused even when hidden: unpublishing its page would follow it again, into this one.
      const chain = "That address is already part of another redirect. Point both at where people should end up instead";
      if (rules.some((rule) => destinationKey(atHelp(rule.to)) === from.from)) {
        throw new OperationError(400, "invalid_input", chain);
      }
      if (target && rules.some((rule) => rule.from === target)) {
        const hiddenOf = await hiddenRules(projectId);
        if (!(await hiddenOf([target])).has(target)) {
          throw new OperationError(400, "invalid_input", chain);
        }
      }
      return tx.portalRedirect.create({ data: { projectId, from: from.from, to: to.to }, select: view });
    });
    forgetRedirects(slug);
    return { redirect };
  },
});

export const deleteRedirect = defineOperation({
  name: "redirects.delete",
  title: "Delete a redirect",
  summary: "Stop a redirect: its old address is the portal's again.",
  method: "DELETE",
  path: "/redirects/{id}",
  scope: "write",
  access: "admin",
  input: z.object({ id: z.string().describe("The redirect's id, from redirects.list").meta({ examples: ["cm3redirect0001"] }) }),
  output: z.object({ deleted: z.string().describe("The id of the redirect deleted").meta({ examples: ["cm3redirect0001"] }) }).describe("The redirect deleted"),
  run: async ({ projectId }, input) => {
    const { count } = await prisma.portalRedirect.deleteMany({ where: { id: input.id, projectId } });
    if (count === 0) {
      throw new OperationError(404, "not_found", "There's no such redirect");
    }
    forgetRedirects(await projectSlug(projectId));
    return { deleted: input.id };
  },
});

export const removeImportedRedirects = defineOperation({
  name: "redirects.removeImported",
  title: "Remove imported redirects",
  summary:
    "Stop every old address an import from another tool kept (redirects.list's `imported`): they're the portal's again. The team's redirects stay. Not while an import is bringing the help center across (409): it would keep adding them.",
  method: "DELETE",
  path: "/imported-redirects",
  scope: "write",
  access: "admin",
  errors: [409],
  input: z.object({}),
  output: z.object({ removed: z.number().int().describe("How many were removed").meta({ examples: [120] }) }).describe("The imported redirects removed"),
  run: async ({ projectId }) => {
    const removed = await prisma.$transaction(async (tx) => {
      // Under the project's lock, which an import's pages save under too: none adds one after this.
      await lockProject(tx, projectId);
      if (await tx.dataImport.findFirst({ where: { projectId, state: "RUNNING", parts: { has: "docs" } }, select: { id: true } })) {
        throw new OperationError(409, "conflict", "An import is bringing your help center across. Remove its redirects once it's done.");
      }
      return (await tx.importedRedirect.deleteMany({ where: { projectId } })).count;
    });
    forgetRedirects(await projectSlug(projectId));
    return { removed };
  },
});
