import { attachmentPreviewKey, UPLOAD_IMAGE_TYPES } from "@tuti/content/media";
import { prisma } from "@tuti/db";
import type { JobInput } from "@tuti/shared";
import { mediaStorage } from "@tuti/shared/storage";
import sharp from "sharp";

import { ACCEPTED_FORMATS, MAX_INPUT_PIXELS } from "./images";
import type { JobLogger, JobResult } from "./index";

/** Attachments looked at in a run (each minute): the newest first, so older ones are worked through behind them. */
const BATCH = 20;
/** No picture is started after this long: with one at its limits, a run ends well within Hatchet's 60 seconds. */
const RUN_MS = 30_000;
const PICTURE_SECONDS = 10;
/**
 * The most a conversation shows a picture at (12rem high, in a message 30rem wide at most: components/inbox/message-attachments.tsx),
 * twice over for a 2x screen. A tall one is higher, to be as wide as the phone app shows every picture (220 points,
 * twice over: apps/mobile's conversation screen), up to `maxHeight`: a WebP can't be taller than 16,383, and a phone
 * opens the whole copy to show the middle of it.
 */
const PREVIEW = { width: 960, height: 384, minWidth: 440, maxHeight: 4096 };
/** A file this small is shown as it is; and so is one whose small copy wouldn't be half of it. */
const SMALL_BYTES = 50 * 1024;
/** How long after a picture came a storage that fails is asked again about it: the run stops there, so the others wait too. */
const RETRY_MS = 60 * 60_000;
const PICTURE_TYPES = new Set<string>(UPLOAD_IMAGE_TYPES);

/**
 * Makes the small copies that conversations show of the pictures sent in them (the file itself is what a click opens,
 * an email carries and the AI reads); ones from before previews are reached the same way. A job of its own each minute,
 * so no message ever waits for one: until it's there, the picture itself is shown.
 *
 * Each is marked looked at before it's opened, so one that stops the worker is never opened again. Its small copy is
 * stored under its row's lock: whoever deletes the row waits, then deletes both files, so none is left behind by itself.
 * Not a sample conversation's: "Remove sample content" doesn't delete files.
 */
export async function previewAttachments(_input: JobInput<"previewAttachments">, log: JobLogger): Promise<JobResult> {
  const storage = mediaStorage();
  if (!storage) {
    return { skipped: true };
  }
  const until = Date.now() + RUN_MS;
  let looked = 0;
  let made = 0;
  while (looked < BATCH && Date.now() < until) {
    // conversation_attachment_unpreviewed_idx.
    const [file] = await prisma.$queryRaw<{ id: string; key: string; contentType: string; createdAt: Date; sample: boolean }[]>`
      UPDATE conversation_attachment a SET preview = false
      FROM conversation_message m JOIN conversation c ON c.id = m."conversationId"
      WHERE m.id = a."messageId" AND a.id = (
        SELECT id FROM conversation_attachment
        WHERE preview IS NULL AND "messageId" IS NOT NULL
        ORDER BY "createdAt" DESC LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      RETURNING a.id, a.key, a."contentType", a."createdAt", c.sample`;
    if (!file) {
      break;
    }
    looked++;
    if (file.sample || !PICTURE_TYPES.has(file.contentType)) {
      continue;
    }
    const previewKey = attachmentPreviewKey(file.key);
    try {
      // Lost from the storage: nothing to try again.
      const picture = (await storage.head(file.key)) && (await readPicture(await storage.get(file.key), file.id, log));
      if (!picture) {
        continue;
      }
      const { width, height, small } = picture;
      await prisma.$transaction(
        async (tx) => {
          const locked = await tx.$queryRaw<unknown[]>`SELECT 1 FROM conversation_attachment WHERE id = ${file.id} FOR UPDATE`;
          if (locked.length === 0) {
            return;
          }
          if (small) {
            await storage.put(previewKey, small, "image/webp");
          }
          await tx.conversationAttachment.update({ where: { id: file.id }, data: { preview: !!small, width, height } });
          made += small ? 1 : 0;
        },
        { timeout: 15_000 },
      );
    } catch (error) {
      // The storage's failure (or the database's), not the picture's: the next run tries it again, for an hour.
      log.warn(`attachment ${file.id}: its preview wasn't made: ${(error as Error).message}`);
      const { count } = await prisma.conversationAttachment.updateMany({
        where: { id: file.id },
        data: { preview: Date.now() - file.createdAt.getTime() < RETRY_MS ? null : false },
      });
      // Its lock was lost (the storage took too long) and the row deleted meanwhile.
      if (count === 0) {
        await storage.delete(previewKey);
      }
      break;
    }
  }
  return { looked, made };
}

/** An animated PNG reads as a plain one: its animation's chunk, always before the picture's own data, says so. */
function isAnimatedPng(body: Uint8Array): boolean {
  const bytes = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  return bytes.subarray(0, Math.max(0, bytes.indexOf("IDAT"))).includes("acTL");
}

/**
 * A picture's size as it's shown (turned upright) and its small copy, or null for one that's fine as it is: small
 * already, or moving (a copy is one frame). Null for a file that isn't a picture we read, is broken or is too large to
 * open: it's shown as it was sent.
 */
async function readPicture(body: Uint8Array, id: string, log: JobLogger): Promise<{ width: number; height: number; small: Uint8Array | null } | null> {
  try {
    const image = sharp(body, { limitInputPixels: MAX_INPUT_PIXELS });
    const { format, pages = 1, autoOrient: size } = await image.metadata();
    // By its content, not the type it was sent as: an SVG sent as a PNG is never drawn.
    if (!ACCEPTED_FORMATS.has(format)) {
      return null;
    }
    if (body.byteLength <= SMALL_BYTES || format === "gif" || pages > 1 || (format === "png" && isAnimatedPng(body))) {
      return { ...size, small: null };
    }
    const width = Math.max(PREVIEW.minWidth, Math.min(PREVIEW.width, Math.round((PREVIEW.height * size.width) / size.height)));
    const small = await image
      .rotate()
      .resize({ width, height: PREVIEW.maxHeight, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .timeout({ seconds: PICTURE_SECONDS })
      .toBuffer();
    return { ...size, small: small.byteLength * 2 < body.byteLength ? small : null };
  } catch (error) {
    log.warn(`attachment ${id} can't be read as a picture: ${(error as Error).message}`);
    return null;
  }
}
