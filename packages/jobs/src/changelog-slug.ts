import { prisma, type Prisma } from "@tuti/db";
import { titleSlug } from "@tuti/shared/post-urls";

import type { JobLogger } from "./index";
import { lockProject } from "./running-draft";

/** The portal's own pages under /changelog/ (/changelog/subscription, /changelog/page/<n>): no entry's slug. */
const RESERVED = ["subscription", "page"];

/**
 * Gives entry `entryId` its portal address, /changelog/<slug>, if it has none, and returns it: from its title ("dark-mode",
 * then "dark-mode-2", … where another entry in the project has it, or a deleted one had it), never all digits (so it's never taken for a number
 * at /changelog/<number>), "update" for those. Set at its first publish, then kept: retitling a published entry never
 * breaks its links, and until then a draft's slug follows its title. Call it with the project locked (lockProject), in the
 * transaction that publishes it, so two publishes can't pick the same one.
 */
export async function claimChangelogSlug(tx: Prisma.TransactionClient, entryId: string, { numberAddress = false } = {}): Promise<string> {
  const entry = await tx.changelogEntry.findUniqueOrThrow({ where: { id: entryId }, select: { projectId: true, title: true, slug: true } });
  if (entry.slug) {
    return entry.slug;
  }
  const fromTitle = titleSlug(entry.title, "update");
  const base = /^\d+$/.test(fromTitle) ? "update" : fromTitle;
  const [taken, retired] = await Promise.all([
    tx.changelogEntry.findMany({ where: { projectId: entry.projectId, slug: { startsWith: base } }, select: { slug: true } }),
    // A deleted entry's (changelog.delete): its old links still name it.
    tx.changelogRetiredSlug.findMany({ where: { projectId: entry.projectId, slug: { startsWith: base } }, select: { slug: true } }),
  ]);
  const used = new Set([...RESERVED, ...taken.map((row) => row.slug), ...retired.map((row) => row.slug)]);
  let slug = base;
  for (let n = 2; used.has(slug); n++) {
    slug = `${base}-${n}`;
  }
  await tx.changelogEntry.update({ where: { id: entryId }, data: { slug, numberAddress } });
  return slug;
}

/**
 * Deletes the changelog entries `where` names, for good, retiring their slugs (changelog_retired_slug): claimChangelogSlug
 * never gives them to another entry, so a deleted entry's links, feed guid and the widget's records of it stay its own.
 * Every way entries are deleted goes through here (a project's own deletion takes its retired slugs with it). Call it in a
 * transaction.
 */
export async function deleteChangelogEntries(tx: Prisma.TransactionClient, where: Prisma.ChangelogEntryWhereInput) {
  const slugged = await tx.changelogEntry.findMany({ where: { AND: [where, { slug: { not: null } }] }, select: { projectId: true, slug: true } });
  await tx.changelogRetiredSlug.createMany({ data: slugged.map(({ projectId, slug }) => ({ projectId, slug: slug! })), skipDuplicates: true });
  return tx.changelogEntry.deleteMany({ where });
}

/**
 * Gives every published entry without a slug one (claimChangelogSlug): those published before entries had slugs, and any
 * the previous release published during a deploy. When the server starts; until then their addresses are their numbers,
 * which is why they keep redirecting to their slugs' (numberAddress).
 */
export async function fillChangelogSlugs(log: JobLogger) {
  const entries = await prisma.changelogEntry.findMany({ where: { slug: null, publishedAt: { not: null } }, orderBy: { publishedAt: "asc" }, select: { id: true, projectId: true } });
  for (const { id, projectId } of entries) {
    await prisma
      .$transaction(async (tx) => {
        await lockProject(tx, projectId);
        await claimChangelogSlug(tx, id, { numberAddress: true });
      })
      .catch((error: unknown) => log.warn(`changelog entry ${id}'s slug wasn't set: ${String(error)}`));
  }
  return entries.length;
}
