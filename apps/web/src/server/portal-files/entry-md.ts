import { prisma } from "@tuti/db";

import type { PortalFile } from "./file";

import { formatDate } from "@/lib/format";
import { SIGNED_OUT } from "@/lib/read-access";
import { visibleEntry } from "@/lib/reader-groups";
import { displayDoc } from "@/server/content";
import { portalAddress } from "@/server/custom-domains";
import { articleMarkdown } from "@/server/docs-queries";
import { entryAt, entryLanguageAsked, inLanguage } from "@/server/changelog-queries";
import { portalHref, portalLanguage } from "@/lib/portal-request";
import { changelogKey, changelogPath } from "@/lib/post-urls";

import { askedLanguageLive } from "./language";

/**
 * A published changelog entry as Markdown, at /changelog/<slug>.md (proxy.ts sends it here), for AI tools: its title, date
 * and content. /changelog/<number>.md, the old address of one published before slugs, redirects there; another's number is
 * nothing (entryAt).
 */
export async function entryFile(project: string, param: string): Promise<PortalFile | null> {
  const at = entryAt(param);
  const read = at
    ? await prisma.changelogEntry.findFirst({
        // For everyone only, as it's kept in shared caches: an entry for some groups is on its page alone.
        where: { project: { slug: project }, publishedAt: { not: null }, AND: [at, visibleEntry(SIGNED_OUT)] },
        select: { id: true, number: true, slug: true, title: true, body: true, content: true, publishedAt: true, sample: true },
      })
    : null;
  if (!read) {
    return null;
  }
  // Its old address (its number): to its slug's for good. Not kept by any cache: the entry may be unpublished.
  if (param !== changelogKey(read)) {
    return { status: 308, body: "", headers: { location: await portalHref(`${changelogPath(read)}.md`), "cache-control": "private, no-store" } };
  }
  // At a language's address (/de/changelog/<slug>.md): in its version there where it's current, else the default
  // language's, as its page (docs/plan.md L17).
  const [[entry], { prefix, language }, live] = await Promise.all([inLanguage([read], await entryLanguageAsked()), portalLanguage(), askedLanguageLive(project)]);
  const doc = displayDoc(entry);
  // Its date in the address's language, as its page's.
  const date = { type: "paragraph", content: [{ type: "text", text: formatDate(entry.publishedAt!, language ?? undefined) }] };
  return {
    body: await articleMarkdown({ title: entry.title, doc: { ...doc, content: [date, ...(doc.content ?? [])] } }),
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      // As the RSS feed: a published entry is for everyone who may read the portal (a private one's, and the team's preview
      // of a language that isn't live, proxy.ts keeps from shared caches).
      "cache-control": "public, max-age=300",
      // Search engines index the entry's page, not this copy of it: at this language's address where it's translated
      // into it (and it's live), else the default language's.
      link: `<${await portalAddress(project)}${entry.lang && live ? prefix : ""}${changelogPath(read)}>; rel="canonical"`,
      // Sample content (server/sample-content.ts) isn't for search engines.
      ...(entry.sample && { "x-robots-tag": "noindex" }),
    },
  };
}
