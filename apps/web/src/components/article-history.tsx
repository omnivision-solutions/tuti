import { changedParagraphs } from "@/lib/docs-review";
import { diffBlocks } from "@tuti/content";
import type { MediaUrls } from "@tuti/content/media";
import { displayDoc } from "@/lib/display-doc";
import { plural } from "@/lib/autopilot-words";
import { HistoryIcon } from "lucide-react";
import Link from "next/link";

import { ArticleDiff } from "@/components/article-diff";
import { RestoreVersionButton } from "@/components/docs";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { formatDate, timeAgo } from "@/lib/format";
import type { ArticleVersionRow } from "@/server/operations/docs-article";

/** A person's initials, as the sidebar shows them ("OO"). */
const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

type Version = {
  title: string;
  body: string;
  content: unknown;
  collection: { name: string } | null;
};

/**
 * An article's saved versions (`revisions`, docs.article's), newest first (in its page's History panel); `selectedId`'s
 * (`?history&revision=…`) shows what changed since, and can be restored. `current` is the version saved last.
 */
export async function ArticleHistory({
  projectSlug,
  article,
  revisions,
  current,
  selectedId,
  keep = "",
  limit = 10,
  mediaUrls,
}: {
  projectSlug: string;
  /** More of the page's address its links keep (`&from=autopilot`). */
  keep?: string;
  limit?: number;
  article: { id: string; slug: string; publishedAt: Date | null };
  revisions: ArticleVersionRow[];
  current: Version;
  selectedId: string | undefined;
  /** The media of the version its diff shows (docs.article's: the one picked, else the one before the current), not every version it lists. */
  mediaUrls: MediaUrls | null;
}) {
  const shown = revisions.slice(0, Math.max(10, limit, revisions.findIndex((r) => r.id === selectedId) + 1));
  const selected = revisions.find((revision) => revision.id === selectedId) ?? (selectedId === undefined ? revisions[1] : undefined);
  const diff = selected && ArticleDiff({ before: selected, after: current, around: 0, same: "No changes: it's the same as the current version.", mediaUrls });
  const fullDiff = selected && ArticleDiff({ before: selected, after: current, same: "No changes: it's the same as the current version.", mediaUrls });
  return (
    <>
      {/* Each save: who, when, and what it was called then; the open one marked, the newest the current. */}
      <ol aria-label="Versions" className="flex flex-col gap-1">
        {shown.map((revision, index) => {
          const changed = revisions[index + 1] ? changedParagraphs(diffBlocks(displayDoc(revisions[index + 1]!), displayDoc(revision))) : 0;
          return (
          <li key={revision.id}>
            <Link
              href={`?history&revision=${revision.id}&versions=${shown.length}${keep}`}
              scroll={false}
              aria-current={revision === selected ? "true" : undefined}
              className="flex items-start gap-2.5 rounded-lg py-2.5 outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Avatar aria-hidden className="size-8">
                {revision.author?.image && <AvatarImage src={revision.author.image} alt="" />}
                <AvatarFallback>{initials(revision.author?.name ?? "?")}</AvatarFallback>
              </Avatar>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  <time dateTime={revision.savedAt} title={formatDate(new Date(revision.savedAt))}>
                    Saved {timeAgo(new Date(revision.savedAt))}
                  </time>
                  {index === 0 && <Badge>Current</Badge>}
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {[revision.author?.name ?? "Someone whose account is gone", revisions[index + 1] ? (changed ? plural(changed, "paragraph") + " changed" : null) : null, revision.title !== current.title && `Titled “${revision.title}”`]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
            </Link>
            {revision === selected && (
              <section role="region" aria-labelledby="version-title" className="docs-version-diff m-[0_0_12px_16px] p-[8px_0_4px_25px] border-l-2 border-primary text-[13px] [&_[data-slot='button']]:h-7.5 [&_[data-slot='button']]:text-[13px] [&_.rich-text]:text-[13px] [&_.rich-text]:leading-[1.6] [&_[data-slot='card']]:overflow-visible">
                <h3 id="version-title" className="mb-2 text-xs font-medium text-muted-foreground">
                  Changes since this version
                </h3>
                {selected === revisions[0] && <p className="mb-2 text-xs text-muted-foreground">This is the current version.</p>}
                {diff}
                <details className="mt-3">
                  <summary className="cursor-pointer text-xs text-muted-foreground">Show full comparison</summary>
                  <div className="mt-3">
                    {fullDiff}
                  </div>
                </details>
                {selected !== revisions[0] && (
                  <div className="mt-3">
                    <RestoreVersionButton
                      projectSlug={projectSlug}
                      slug={article.slug}
                      revision={selected.id}
                      published={article.publishedAt !== null}
                    />
                  </div>
                )}
              </section>
            )}
          </li>
        ); })}
      </ol>
      {shown.length < revisions.length && <Link className="text-xs text-muted-foreground underline" scroll={false} href={`?history${selected ? `&revision=${selected.id}` : ""}&versions=${shown.length + 10}${keep}`}>Show earlier versions</Link>}
      {revisions.length === 1 && (
        <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
          <HistoryIcon aria-hidden className="size-6 text-muted-foreground" />
          <p className="text-sm font-medium">No earlier versions yet</p>
          <p className="max-w-xs text-sm text-muted-foreground">
            Each time you save a change, the version before it is kept here, to compare and restore.
          </p>
        </div>
      )}
    </>
  );
}
