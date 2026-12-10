import { diffBlocks, nearChanges } from "@tuti/content";
import { RichText } from "@tuti/content/react";

import type { MediaUrls } from "@tuti/content/media";

import { displayDoc } from "@/lib/display-doc";

type ArticleVersion = { title: string; body: string; content: unknown; collection: { name: string } | null };

/**
 * What changed from one version of an article to another: its title, collection and blocks, formatted
 * as readers see them. `same` says there's nothing. With `around`, only the changed blocks show, each
 * with that many unchanged ones on either side. `mediaUrls`: its images' and videos' addresses, from the read that gave
 * both versions.
 */
export function ArticleDiff({
  before,
  after,
  same,
  around,
  mediaUrls: media,
}: {
  before: ArticleVersion;
  after: ArticleVersion;
  same: string;
  around?: number;
  mediaUrls: MediaUrls | null;
}) {
  const [a, b] = [displayDoc(before), displayDoc(after)];
  const all = diffBlocks(a, b);
  const blocks = around === undefined ? all : nearChanges(all, around);
  const fields = [
    { label: "Title", before: before.title, after: after.title },
    { label: "Collection", before: before.collection?.name ?? "None", after: after.collection?.name ?? "None" },
  ].filter((field) => field.before !== field.after);
  if (fields.length === 0 && all.every((block) => block.kind === "same")) {
    return <p className="text-sm text-muted-foreground">{same}</p>;
  }
  return (
    <div data-diff className="flex flex-col gap-1 text-sm break-words">
      {fields.map((field) => (
        <p key={field.label} className="mb-2">
          {field.label}: <del className="bg-destructive/10 text-destructive">{field.before}</del>{" "}
          <ins className="bg-soft text-soft-foreground no-underline">{field.after}</ins>
        </p>
      ))}
      {blocks.map(({ kind, doc }, index) => {
        const text = <RichText doc={doc} mediaUrls={media} className="rich-text" />;
        return kind === "same" ? (
          <div key={index} className="px-2 py-1 text-muted-foreground">
            {text}
          </div>
        ) : kind === "removed" ? (
          <del key={index} className="block rounded-md bg-destructive/10 px-2 py-1 text-destructive">
            {text}
          </del>
        ) : (
          <ins key={index} className="block rounded-md bg-soft px-2 py-1 text-soft-foreground no-underline">
            {text}
          </ins>
        );
      })}
    </div>
  );
}
