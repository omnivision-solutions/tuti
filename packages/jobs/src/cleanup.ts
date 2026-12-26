import { attachmentKeys, mediaKeys } from "@tuti/content/media";
import { prisma } from "@tuti/db";
import type { JobInput } from "@tuti/shared";
import { type MediaStorage, mediaStorage } from "@tuti/shared/storage";

import { forgetDeletedProjectDomains } from "./email-domains";
import type { JobLogger, JobResult } from "./index";

/** How long an upload may wait to be used in saved content. */
export const UNUSED_UPLOAD_HOURS = 24;
const BATCH = 500;
/** The window guests' limits count their actions in (apps/web server/guests.ts: GUEST_LIMITS). */
export const GUEST_LIMIT_WINDOW_MS = 60 * 60 * 1000;

/** Files deleted in one request (S3's DeleteObjects takes a thousand at most). */
const FILES_A_REQUEST = 1000;

/**
 * Deletes these files, a thousand a request; those a request couldn't delete (all of them, where the storage has no
 * DeleteObjects) are deleted one by one instead, each that can't be logged. How many couldn't be.
 */
async function deleteFiles(storage: MediaStorage, keys: string[], log: JobLogger): Promise<number> {
  let failed = 0;
  for (let at = 0; at < keys.length; at += FILES_A_REQUEST) {
    const batch = keys.slice(at, at + FILES_A_REQUEST);
    try {
      await storage.deleteMany(batch);
    } catch (reason) {
      const left = (reason as Error & { keys?: string[] }).keys ?? batch;
      log.warn(`couldn't delete ${left.length} of ${batch.length} files together, so one by one: ${(reason as Error).message}`);
      for (const key of left) {
        try {
          await storage.delete(key);
        } catch (error) {
          failed++;
          log.warn(`couldn't delete ${key}: ${(error as Error).message}`);
        }
      }
    }
  }
  return failed;
}

/**
 * Deletes uploads that no saved content uses a day after they started (people
 * who uploaded and never posted, failed uploads). Rows are claimed first, in one
 * statement that only takes still-unused uploads: content being saved marks its
 * uploads used in the same transaction (server/content.ts `attachMedia`) and rolls
 * back if one is gone, so files are never deleted from under saved content.
 * ponytail: a file whose delete fails is logged and left behind (nothing points
 * at it); runs hourly in batches of 500. Also clears guests' actions older than their limits' window.
 */
export async function cleanupMedia(_input: JobInput<"cleanupMedia">, log: JobLogger): Promise<JobResult> {
  // Guests' actions past their limits' hour count for nothing now (apps/web server/guests.ts), with media storage or without.
  const { count: guestActions } = await prisma.guestAction.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - GUEST_LIMIT_WINDOW_MS) } } });
  const storage = mediaStorage();
  if (!storage) {
    return { skipped: true, guestActions };
  }
  const cutoff = new Date(Date.now() - UNUSED_UPLOAD_HOURS * 60 * 60 * 1000);
  const claimed = await prisma.$queryRaw<{ id: string; width: number | null }[]>`
    DELETE FROM media
    WHERE id IN (
      SELECT id FROM media WHERE "attachedAt" IS NULL AND "createdAt" < ${cutoff} LIMIT ${BATCH} FOR UPDATE SKIP LOCKED
    )
    AND "attachedAt" IS NULL
    RETURNING id, width`;

  let failed = await deleteFiles(storage, claimed.flatMap(mediaKeys), log);
  // The team's uploads for replies never sent: the same way, claimed only while still no message has them.
  const unsent = await prisma.$queryRaw<{ key: string }[]>`
    DELETE FROM conversation_attachment
    WHERE id IN (
      SELECT id FROM conversation_attachment WHERE "messageId" IS NULL AND "createdAt" < ${cutoff} LIMIT ${BATCH} FOR UPDATE SKIP LOCKED
    )
    AND "messageId" IS NULL
    RETURNING key`;
  failed += await deleteFiles(storage, unsent.flatMap(({ key }) => attachmentKeys(key)), log);
  log.info(`deleted ${claimed.length} unused upload(s) and ${unsent.length} unsent attachment(s); ${failed} file(s) couldn't be deleted`);
  return { deleted: claimed.length, unsentAttachments: unsent.length, failedFiles: failed, guestActions };
}

/** How long after a project is deleted its stored files are swept (an upload or job still running then finishes within it). */
const DELETED_PROJECT_SWEEP_HOURS = 24;

/**
 * A deleted project's stored files (project.delete saved its uploads' keys, in its transaction): every hour for a day,
 * those keys and everything under `attachments/<id>/` (an upload, import or inbound email still running stores there,
 * as ids are never reused), deleted in storage's batch deletes, so a file put after the deletion goes too; then its row,
 * once no email domain a provider failed to forget is left on it (each tried again every run).
 * ponytail: every deleted project each run (a few a day); a row whose delete fails stays for the next run, past the day too.
 */
export async function sweepDeletedProjects(_input: JobInput<"sweepDeletedProjects">, log: JobLogger): Promise<JobResult> {
  const storage = mediaStorage();
  const cutoff = new Date(Date.now() - DELETED_PROJECT_SWEEP_HOURS * 60 * 60 * 1000);
  let failed = 0;
  let forgotten = 0;
  const projects = await prisma.deletedProject.findMany({ select: { id: true, keys: true, deletedAt: true, emailDomains: true } });
  for (const { id, keys, deletedAt, emailDomains } of projects) {
    // Its email domains a provider failed to forget, tried again (each one done is taken off the row).
    await forgetDeletedProjectDomains(id, emailDomains);
    try {
      // Without media storage, nothing was stored.
      if (storage) {
        await storage.deleteMany([...keys, ...(await storage.list(`attachments/${id}/`))]);
      }
      if (deletedAt < cutoff) {
        // Kept while a provider may still have one of its email domains.
        forgotten += (await prisma.deletedProject.deleteMany({ where: { id, emailDomains: { isEmpty: true } } })).count;
      }
    } catch (error) {
      failed++;
      log.warn(`couldn't delete deleted project ${id}'s files: ${(error as Error).message}`);
    }
  }
  log.info(`swept ${projects.length} deleted project(s)' files, ${forgotten} for the last time; ${failed} failed`);
  return { swept: projects.length, forgotten, failed };
}

/** An upload stays attached for this long after the last save of content that uses it. */
export const RELEASE_AFTER_HOURS = 24;

/**
 * Releases uploads that no content in their project uses any more (content deleted, or
 * edited out of it): `cleanupMedia` deletes them on its next hourly run (they were uploaded
 * more than a day ago) and their quota frees.
 * A sweep rather than bookkeeping on every delete: it reads what's saved, so no delete or
 * edit path can forget to free something. "Uses" means an image node in any post, comment,
 * changelog entry or comment on one, docs article (deleted ones too, until `purgeArticles` removes them), an
 * article's unpublished changes or kept article revision, plus the project's branding images, changelog covers, screenshots, knowledge sources' files, its team's and users' avatars uploaded in it, and a running CSV import's files. A new column that holds a media
 * id must be added to `used` below, or its uploads are released and deleted.
 *
 * Races: every save marks its uploads attached again (`attachMedia`, now), and the release
 * is one statement that only takes uploads attached before the cutoff. A save that
 * committed before the statement started is seen; one still running when the statement
 * reaches its upload either holds the row (Postgres re-checks `attachedAt` on the saved
 * row, now recent, and skips it) or attaches it again after the release. The day also
 * lets someone put back an image they just edited out.
 * ponytail: one statement per project scanning all its content; daily, so fine until a
 * project has millions of rows (then keep a media id list per row, maintained on save).
 */
export async function releaseMedia(_input: JobInput<"releaseMedia">, log: JobLogger): Promise<JobResult> {
  const cutoff = new Date(Date.now() - RELEASE_AFTER_HOURS * 60 * 60 * 1000);
  const projects = await prisma.$queryRaw<{ projectId: string }[]>`
    SELECT DISTINCT "projectId" FROM media WHERE "attachedAt" < ${cutoff}`;
  let released = 0;
  for (const { projectId } of projects) {
    // An avatar is kept only while its owner is on the team of the project it was uploaded in, or one of its users
    // (an import copies theirs: @tuti/jobs import-feedback.ts): someone who left gets their initials back (their
    // `image` too, while it's still that upload), and the upload is released below.
    await prisma.$executeRaw`
      UPDATE "user" SET
        image = CASE WHEN image LIKE 'm/' || "imageId" || '/%' THEN NULL ELSE image END,
        "imageId" = NULL
      WHERE "imageId" IN (SELECT id FROM media WHERE "projectId" = ${projectId} AND "attachedAt" < ${cutoff})
        AND id NOT IN (SELECT "userId" FROM team_member WHERE "projectId" = ${projectId})
        AND id NOT IN (SELECT "userId" FROM sso_identity WHERE "projectId" = ${projectId})`;
    released += await prisma.$executeRaw`
      WITH content AS (
        SELECT content FROM post WHERE "projectId" = ${projectId}
        UNION ALL SELECT c.content FROM comment c JOIN post p ON p.id = c."postId" WHERE p."projectId" = ${projectId}
        UNION ALL SELECT n.content FROM post_note n JOIN post p ON p.id = n."postId" WHERE p."projectId" = ${projectId}
        UNION ALL SELECT content FROM changelog_entry WHERE "projectId" = ${projectId}
        UNION ALL SELECT c.content FROM changelog_comment c JOIN changelog_entry e ON e.id = c."entryId" WHERE e."projectId" = ${projectId}
        UNION ALL SELECT content FROM article WHERE "projectId" = ${projectId}
        UNION ALL SELECT r.content FROM article_revision r JOIN article a ON a.id = r."articleId" WHERE a."projectId" = ${projectId}
        UNION ALL SELECT ch.content FROM article_changes ch JOIN article a ON a.id = ch."articleId" WHERE a."projectId" = ${projectId}
        -- Versions in other languages: the team's uploads in them, and the source's images a translation copies (kept while
        -- a version shows them, even once the source drops one); an article version's draft too.
        UNION ALL SELECT content FROM changelog_translation WHERE "projectId" = ${projectId}
        UNION ALL SELECT content FROM article_translation WHERE "projectId" = ${projectId}
        UNION ALL SELECT draft FROM article_translation WHERE "projectId" = ${projectId}
      ),
      used AS (
        SELECT jsonb_path_query(content, '$.**.mediaId') #>> '{}' AS id FROM content WHERE content IS NOT NULL
        -- Uploaded videos keep theirs as the video node's id (@tuti/content isHostedVideo).
        UNION ALL SELECT jsonb_path_query(content, '$.** ? (@.type == "video" && @.attrs.provider == "upload").attrs.id') #>> '{}' FROM content WHERE content IS NOT NULL
        -- The project's branding images (logos, favicon, share image), the widget launcher's icon and the changelog's cover background.
        UNION ALL SELECT unnest(ARRAY["brandLogoId", "brandLogoDarkId", "brandFaviconId", "seoImageId", "widgetIconImageId", "changelogCoverBackgroundId"]) FROM project WHERE id = ${projectId}
        UNION ALL SELECT "coverId" FROM changelog_entry WHERE "projectId" = ${projectId}
        -- Screenshots' images, for as long as their screenshot is kept.
        UNION ALL SELECT "imageId" FROM screenshot WHERE "projectId" = ${projectId}
        -- Files the AI answers from, for as long as their knowledge source is kept.
        UNION ALL SELECT "mediaId" FROM knowledge_source WHERE "projectId" = ${projectId}
        -- Avatars uploaded from Account (an upload in whichever project they had open), or copied by an import, their owners on its team or its users (above).
        UNION ALL SELECT "imageId" FROM "user" WHERE "imageId" IN (SELECT id FROM media WHERE "projectId" = ${projectId} AND "attachedAt" < ${cutoff})
        -- A CSV import's files (import-sources/csv.ts), while it runs.
        UNION ALL SELECT jsonb_path_query("sourceState", '$.files.*.mediaId') #>> '{}' FROM data_import WHERE "projectId" = ${projectId} AND state = 'RUNNING' AND "sourceState" IS NOT NULL
      )
      UPDATE media SET "attachedAt" = NULL
      WHERE "projectId" = ${projectId}
        AND "attachedAt" < ${cutoff}
        AND id NOT IN (SELECT id FROM used WHERE id IS NOT NULL)`;
  }
  log.info(`released ${released} upload(s) no content uses any more, in ${projects.length} project(s)`);
  return { released, projects: projects.length };
}
