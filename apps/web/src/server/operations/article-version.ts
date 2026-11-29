import { prisma } from "@tuti/db";
import { newestRevision } from "@tuti/jobs";
import { z } from "zod";

import { displayDoc } from "../content";
import { mediaUrls } from "../media-urls";
import { actingUserId, defineOperation, OperationError } from "./define";

const id = z.string().trim().min(1).max(100);

/**
 * A version of article `slug` for its editor to show beside the text: `revision` (one its save left, merged onto
 * Autopilot's edits), with whether the parts it kept since `since` (the version the editor opened on) are Autopilot's
 * edits only; or, without `revision`, the newest (its unpublished changes, else what's published), for an editor whose
 * save was refused.
 */
export const getArticleVersion = defineOperation({
  name: "articles.version",
  title: "Read an article's version for its editor",
  summary: "A saved version of an article, or its newest, with its text, for the editor to show beside its own.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  errors: [404],
  input: z.object({ slug: z.string().trim().min(1).max(80), revision: id.optional(), since: id.optional() }),
  output: z.object({
    revision: z.string().nullable(),
    title: z.string(),
    content: z.unknown(),
    mediaUrls: z.record(z.string(), z.string()).nullable(),
    /** The parts kept since `since` are Autopilot's edits only (with `revision`; else false). */
    byAutopilot: z.boolean(),
  }),
  run: async ({ actor, projectId }, { slug, revision, since }) => {
    const article = await prisma.article.findFirst({ where: { projectId, slug, deletedAt: null }, select: { id: true } });
    if (!article) {
      throw new OperationError(404, "not_found", `There's no article “${slug}”`);
    }
    if (revision === undefined) {
      // The revision before the text: a save between the two makes the text newer than it, never older, so a save that
      // says it saw this one is checked again rather than writing over what wasn't shown.
      const newest = await newestRevision(article.id);
      const shown = await prisma.articleChanges.findUnique({ where: { articleId: article.id }, select: { title: true, body: true, content: true } });
      const text = shown ?? (await prisma.article.findUniqueOrThrow({ where: { id: article.id }, select: { title: true, body: true, content: true } }));
      const content = displayDoc(text);
      return { revision: newest, title: text.title, content, mediaUrls: await mediaUrls(content), byAutopilot: false };
    }
    // That revision's own text (a revision never changes), this article's: an id from elsewhere finds nothing.
    const row = await prisma.articleRevision.findFirst({ where: { id: revision, articleId: article.id }, select: { title: true, body: true, content: true, createdAt: true } });
    if (!row) {
      throw new OperationError(404, "not_found", `“${slug}” has no version “${revision}”`);
    }
    const content = displayDoc(row);
    // Whose the parts it kept are: Autopilot's edits only (tagged revisions since the editor's version), or not.
    const from = since ? await prisma.articleRevision.findFirst({ where: { id: since, articleId: article.id }, select: { id: true, createdAt: true } }) : null;
    // Between the two, ties in the same millisecond broken by id (as revisions are ordered everywhere).
    const between = await prisma.articleRevision.findMany({
      where: {
        articleId: article.id,
        AND: [
          from ? { OR: [{ createdAt: { gt: from.createdAt } }, { createdAt: from.createdAt, id: { gt: from.id } }] } : {},
          { OR: [{ createdAt: { lt: row.createdAt } }, { createdAt: row.createdAt, id: { lt: revision } }] },
        ],
      },
      select: { codeChangeActionId: true, authorId: true },
    });
    const byAutopilot = between.some((one) => one.codeChangeActionId) && !between.some((one) => !one.codeChangeActionId && one.authorId && one.authorId !== actingUserId(actor));
    return { revision, title: row.title, content, mediaUrls: await mediaUrls(content), byAutopilot };
  },
});
