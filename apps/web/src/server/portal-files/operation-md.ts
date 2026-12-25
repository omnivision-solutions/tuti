import { operationMarkdown } from "@tuti/shared/api-reference";

import type { PortalFile } from "./file";

import { portalLanguage } from "@/lib/portal-request";
import { apiReferencePage } from "@/server/api-reference-queries";
import { portalAddress } from "@/server/custom-domains";
import { pageLanguages } from "@/server/language-addresses";

/**
 * An API reference's operation as Markdown, at /help/<reference>/<operation>.md (proxy.ts sends it here), for AI tools:
 * for whoever may read its page (apiReferencePage), and a 404 wherever the page is one or shows it locked.
 */
export async function operationFile(project: string, slug: string, operationSlug: string): Promise<PortalFile | null> {
  const [page, { prefix, language }, languages] = await Promise.all([apiReferencePage(project, slug, operationSlug), portalLanguage(), pageLanguages(project)]);
  const operation = page?.kind === "reference" ? page.operations.find((o) => o.slug === operationSlug) : undefined;
  if (page?.kind !== "reference" || !operation) {
    return null;
  }
  return {
    body: operationMarkdown(page.doc, operation, { base: page.reference.baseUrl ?? undefined }),
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      // As an article's .md: never from a shared cache (its tab may become for some readers only), a restricted one not kept at all.
      "cache-control": page.restricted ? "private, no-store" : "private, max-age=300",
      // Search engines index its page, not this copy of it: at a live language's address that language's page (its words
      // there, docs/plan.md L18), as an article's .md; the team's preview of another is canonical to the default's.
      link: `<${await portalAddress(project)}${prefix && language && languages?.live.includes(language) ? prefix : ""}/help/${slug}/${operationSlug}>; rel="canonical"`,
    },
  };
}
