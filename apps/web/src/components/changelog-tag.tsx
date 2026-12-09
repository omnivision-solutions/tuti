import type { ChangelogTag } from "@tuti/db";

import { T } from "@/components/portal-text";
import { Badge } from "@/components/ui/badge";

export const TAG_LABELS: Record<ChangelogTag, string> = { NEW: "New", IMPROVED: "Improved", FIXED: "Fixed", BREAKING: "Breaking" };

/** Each tag's colour, the one place it's set: Breaking in the destructive colour, the rest neutral. */
export const TAG_VARIANTS: Record<ChangelogTag, "secondary" | "destructive"> = {
  NEW: "secondary",
  IMPROVED: "secondary",
  FIXED: "secondary",
  BREAKING: "destructive",
};

export function TagBadge({ tag, className }: { tag: ChangelogTag; className?: string }) {
  return (
    <Badge variant={TAG_VARIANTS[tag]} className={className}>
      {/* In the page's language on the portal; English in the app (the root layout's messages). */}
      <T id={`changelog.tag.${tag}`} />
    </Badge>
  );
}
