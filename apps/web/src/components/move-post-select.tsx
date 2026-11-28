"use client";

import { cn } from "cn";
import { useTransition } from "react";
import { toast } from "sonner";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useRefreshingSave } from "@/components/refreshing-save";

/** Team-only: shows a post's board and moves it to another one. */
export function MovePostSelect({
  projectSlug,
  number,
  boardSlug,
  boards,
  className,
}: {
  projectSlug: string;
  /** The post's number. */
  number: number;
  boardSlug: string;
  boards: { slug: string; name: string }[];
  className?: string;
}) {
  const [pending, startTransition] = useTransition();
  const { client, save } = useRefreshingSave();
  const labels = Object.fromEntries(boards.map((b) => [b.slug, b.name]));

  return (
    <Select
      items={labels}
      value={boardSlug}
      disabled={pending || boards.length < 2}
      onValueChange={(value) =>
        startTransition(async () => {
          const target = String(value);
          const result = await save(() => client.posts.update.mutate({ project: projectSlug, number, board: target }));
          if (result.error) {
            toast.error(result.error);
          } else {
            toast.success(`Moved to ${labels[target]}`);
          }
        })
      }
    >
      <SelectTrigger size="sm" className={cn("max-w-40", className)} aria-label="Board">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {boards.map((board) => (
          <SelectItem key={board.slug} value={board.slug}>
            {board.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
