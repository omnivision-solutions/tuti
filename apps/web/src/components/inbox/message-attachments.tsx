import { fileSize } from "@tuti/content/media";
import { PaperclipIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** A file's size the way people read it: 340 KB, 1.2 MB. */
export { fileSize };

type Attachment = {
  id: string;
  filename: string;
  size: number;
  image: boolean;
  url: string | null;
  /** An image's small copy, once it's made, and the image's own size, once it's read (@tuti/jobs attachment-previews.ts). */
  previewUrl?: string | null;
  width?: number | null;
  height?: number | null;
};

/**
 * An image's space before it's there, so nothing moves as it loads: as wide as `max-h-48` lets it be (its 1px border
 * within that height), its height following. None while its size isn't known: it takes its space as it loads.
 */
const shownWidth = ({ width, height }: Attachment) => (width && height ? { width: `calc(min(${width}px, (12rem - 2px) * ${width / height}) + 2px)` } : undefined);

/**
 * What came with a message: images shown, other files to download; and what couldn't be kept (`imported`: from
 * another tool, named or not, for any reason: too big, unreachable, no media storage).
 */
export function MessageAttachments({
  attachments,
  dropped,
  imported = false,
  cards = false,
  words,
}: {
  attachments: Attachment[];
  dropped: number;
  imported?: string | boolean;
  cards?: boolean;
  /** The widget's, in its reader's language: the list's name and what wasn't brought across; the Inbox's are English. */
  words?: { attachments: string; dropped: string };
}) {
  if (attachments.length === 0 && dropped === 0) {
    return null;
  }
  const images = attachments.filter((a) => a.image && a.url);
  const files = attachments.filter((a) => !a.image || !a.url);
  return (
    <div className="flex flex-col gap-2">
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {images.map((image) => (
            <a key={image.id} href={image.url!} target="_blank" rel="noreferrer" title={image.filename}>
              {/* Not lazy: its link works for an hour or two, and a conversation left open longer would have none to show on scrolling up. */}
              {/* eslint-disable-next-line @next/next/no-img-element -- a signed link to private storage, not an optimisable asset */}
              <img src={image.previewUrl ?? image.url!} alt={image.filename} width={image.width ?? undefined} height={image.height ?? undefined} style={shownWidth(image)} className="max-h-48 max-w-full rounded-md border object-contain" />
            </a>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <ul className={cn("flex flex-col gap-1", cards && "mt-2")} aria-label={words?.attachments ?? "Attachments"}>
          {files.map((file) => (
            <li key={file.id} className={cn("flex min-w-0 items-center gap-1.5 text-sm", cards && "grid min-w-55 grid-cols-[1.875rem_minmax(0,1fr)] gap-x-2.25 gap-y-0 rounded-lg bg-card/80 px-2.25 py-1.75 max-md:min-w-0")}>
              <PaperclipIcon className={cn("size-3.5 shrink-0 text-muted-foreground", cards && "row-span-2 row-start-1 h-8 w-7.5 rounded-sm bg-secondary p-1.75")} aria-hidden />
              {file.url ? (
                <a href={file.url} className={cn("min-w-0 truncate underline underline-offset-4", cards && "text-xs leading-5 font-[550] no-underline")} download={file.filename}>
                  {file.filename}
                </a>
              ) : (
                <span className="min-w-0 truncate">{file.filename}</span>
              )}
              <span className={cn("shrink-0 text-xs text-muted-foreground", cards && "col-start-2")}>{fileSize(file.size)}</span>
            </li>
          ))}
        </ul>
      )}
      {dropped > 0 && (
        <p className="text-xs text-muted-foreground">
          {words
            ? words.dropped
            : imported
            ? `${dropped === 1 ? "1 attachment wasn't" : `${dropped} attachments weren't`} brought across${typeof imported === "string" ? ` from ${imported}` : ""}.`
            : `${dropped === 1 ? "1 attachment wasn't kept" : `${dropped} attachments weren't kept`}: this server has no file storage.`}
        </p>
      )}
    </div>
  );
}
