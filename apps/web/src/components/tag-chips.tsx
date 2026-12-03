import { Badge } from "@/components/ui/badge";

/** A post's tags, read-only: neutral chips that wrap, a long name wrapping inside its chip; on a picked row (its muted fill) the card's colour, to stand out. */
export function TagChips({ tags }: { tags: { id: string; name: string }[] }) {
  return (
    <span className="flex flex-wrap items-start gap-1">
      <span className="sr-only">Tags:</span>
      {tags.map((tag) => (
        <Badge key={tag.id} variant="secondary" className="h-auto max-w-48 justify-start text-left whitespace-normal [overflow-wrap:anywhere] in-data-selected:bg-card">
          {tag.name}
        </Badge>
      ))}
    </span>
  );
}
