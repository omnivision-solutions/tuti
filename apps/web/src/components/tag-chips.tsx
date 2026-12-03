import { Badge } from "@/components/ui/badge";

/** A post's tags, read-only: neutral chips that wrap, a long name cut short (its whole name on hover). */
export function TagChips({ tags }: { tags: { id: string; name: string }[] }) {
  return (
    <span className="flex flex-wrap gap-1">
      <span className="sr-only">Tags:</span>
      {tags.map((tag) => (
        <Badge key={tag.id} variant="secondary" className="max-w-40" title={tag.name}>
          <span className="truncate">{tag.name}</span>
        </Badge>
      ))}
    </span>
  );
}
