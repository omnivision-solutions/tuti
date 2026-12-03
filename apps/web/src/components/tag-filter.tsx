"use client";

import { ChevronDownIcon, TagIcon } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";

import { pillClass } from "@/components/filter-pills";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/** Feedback's Tags filter: a pill whose menu ticks the project's tags (posts with any of them), kept in `?tags=<id>,<id>`. */
export function TagFilter({ tags, picked: given }: { tags: { id: string; name: string }[]; picked: string[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();
  // Ticked at once; the page's read once it lands (or Back/Forward's).
  const [picked, setPicked] = useState(given);
  const [read, setRead] = useState(given);
  if (read !== given) {
    setRead(given);
    setPicked(given);
  }

  const go = (next: string[]) => {
    setPicked(next);
    const params = new URLSearchParams(searchParams);
    // Another list: from its first page.
    params.delete("page");
    if (next.length > 0) {
      params.set("tags", next.join(","));
    } else {
      params.delete("tags");
    }
    const query = params.toString();
    startTransition(() => router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false }));
  };

  const names = tags.filter((tag) => picked.includes(tag.id)).map((tag) => tag.name);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={pillClass(names.length > 0, "max-w-48")} data-pending={pending || undefined}>
        <TagIcon aria-hidden />
        {/* Its name starts with what it shows ("Tags 2", "Billing"), then which. */}
        {names.length === 0 ? (
          "Tags"
        ) : names.length === 1 ? (
          <span className="truncate">
            {names[0]}
            <span className="sr-only"> (tag)</span>
          </span>
        ) : (
          <span>
            Tags <span className="text-muted-foreground tabular-nums">{names.length}</span>
            <span className="sr-only">{` (${names.join(", ")})`}</span>
          </span>
        )}
        <ChevronDownIcon aria-hidden className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 w-56">
        <DropdownMenuGroup>
          {tags.map((tag) => (
            <DropdownMenuCheckboxItem
              key={tag.id}
              checked={picked.includes(tag.id)}
              // As many as the list takes (feedback.list's 50).
              disabled={!picked.includes(tag.id) && picked.length >= 50}
              onCheckedChange={(on) => go(on ? [...picked, tag.id] : picked.filter((id) => id !== tag.id))}
              closeOnClick={false}
            >
              <span className="min-w-0 break-words">{tag.name}</span>
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
        {picked.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => go([])}>Clear</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
