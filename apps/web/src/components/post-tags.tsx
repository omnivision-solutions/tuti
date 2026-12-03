"use client";

import { CheckIcon, PlusIcon, XIcon } from "lucide-react";
import { useEffect, useId, useOptimistic, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { useRefreshingSave } from "@/components/refreshing-save";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

type Tag = { id: string; name: string };
type Change = { add: Tag } | { remove: string };

const byName = (a: Tag, b: Tag) => a.name.localeCompare(b.name);

/**
 * A post's tags (the team's alone) as neutral chips, each taken off with its ×, and "Add tag": the project's tags (`all`)
 * to tick, filtered as it's typed, with "Create “…”" when none has that name. Each pick adds or takes off just that tag
 * (posts.setTags), so a teammate's changes meanwhile stay.
 */
export function PostTags({ projectSlug, number, tags, all }: { projectSlug: string; number: number; tags: Tag[]; all: Tag[] }) {
  const [, startTransition] = useTransition();
  const { client, save } = useRefreshingSave();
  const [shown, change] = useOptimistic(tags, (current: Tag[], next: Change) =>
    "add" in next ? [...current.filter((tag) => tag.id !== next.add.id), next.add].sort(byName) : current.filter((tag) => tag.id !== next.remove),
  );
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const addButton = useRef<HTMLButtonElement>(null);
  const listId = useId();

  const run = (optimistic: Change, call: () => Promise<unknown>) =>
    startTransition(async () => {
      change(optimistic);
      const result = await save(call);
      if (result.error) {
        toast.error(result.error);
      }
    });
  const toggle = (tag: Tag) =>
    shown.some((t) => t.id === tag.id)
      ? run({ remove: tag.id }, () => client.posts.setTags.mutate({ project: projectSlug, number, remove: [tag.id] }))
      : run({ add: tag }, () => client.posts.setTags.mutate({ project: projectSlug, number, add: [tag.id] }));
  const create = (name: string) =>
    run({ add: { id: `new:${name}`, name } }, async () => {
      // An existing name (any case) comes back as that tag.
      const tag = await client.tags.create.mutate({ project: projectSlug, name });
      await client.posts.setTags.mutate({ project: projectSlug, number, add: [tag.id] });
    });

  const typed = query.trim();
  const options: ({ kind: "tag"; tag: Tag } | { kind: "create"; name: string })[] = [
    ...all.filter((tag) => tag.name.toLowerCase().includes(typed.toLowerCase())).map((tag) => ({ kind: "tag" as const, tag })),
    ...(typed && !all.some((tag) => tag.name.toLowerCase() === typed.toLowerCase()) ? [{ kind: "create" as const, name: typed.slice(0, 40) }] : []),
  ];
  const current = Math.min(active, Math.max(options.length - 1, 0));
  // ↑/↓ past the list's edge scroll it, so Enter never picks one out of sight.
  useEffect(() => {
    if (open) {
      document.getElementById(`${listId}-${current}`)?.scrollIntoView({ block: "nearest" });
    }
  }, [open, listId, current]);
  const pick = (option: (typeof options)[number]) => {
    if (option.kind === "tag") {
      toggle(option.tag);
    } else {
      create(option.name);
      setQuery("");
      setActive(0);
    }
  };

  return (
    <div className="flex min-h-8 flex-wrap items-center gap-1.5 py-1">
      {shown.length > 0 && (
        <ul aria-label="Tags" className="contents">
          {shown.map((tag) => (
            <li key={tag.id} className="min-w-0 max-w-full">
              <Badge variant="secondary" className="h-6 max-w-full gap-0.5 pr-0.5 text-sm font-normal">
                <span className="truncate">{tag.name}</span>
                <button
                  type="button"
                  aria-label={`Remove tag “${tag.name}”`}
                  // Just created: its id comes with the refresh, so taking it off waits for that.
                  disabled={tag.id.startsWith("new:")}
                  onClick={() => {
                    // The chip goes: focus to "Add tag", where the row's left.
                    addButton.current?.focus();
                    toggle(tag);
                  }}
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-foreground/10 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
                >
                  <XIcon aria-hidden className="size-3" />
                </button>
              </Badge>
            </li>
          ))}
        </ul>
      )}
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          setQuery("");
          setActive(0);
        }}
      >
        <PopoverTrigger render={<Button ref={addButton} type="button" variant="ghost" size="xs" className="-ml-1.5 text-muted-foreground" />}>
          <PlusIcon />
          Add tag
        </PopoverTrigger>
        <PopoverContent aria-label="Tags" className="w-64 p-1">
          <input
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={options[current] ? `${listId}-${current}` : undefined}
            aria-label="Find or create a tag"
            placeholder="Find or create a tag…"
            maxLength={40}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) {
                return;
              }
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActive((current + 1) % Math.max(options.length, 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive((current - 1 + options.length) % Math.max(options.length, 1));
              } else if (event.key === "Enter") {
                event.preventDefault();
                if (options[current]) {
                  pick(options[current]);
                }
              }
            }}
            className="h-9 w-full border-b bg-transparent px-2 text-base outline-none md:text-sm placeholder:text-muted-foreground"
          />
          <ul id={listId} role="listbox" aria-label="Tags" aria-multiselectable className="max-h-64 overflow-y-auto pt-1 empty:hidden">
            {options.map((option, i) => {
              const picked = option.kind === "tag" && shown.some((tag) => tag.id === option.tag.id);
              return (
                <li
                  key={option.kind === "tag" ? option.tag.id : "create"}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={option.kind === "tag" ? picked : false}
                  onMouseMove={() => setActive(i)}
                  // Keeps focus in the box, where ↑/↓ and Enter work.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pick(option)}
                  className={cn("flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm", i === current && "bg-muted")}
                >
                  {option.kind === "tag" ? (
                    <>
                      <CheckIcon aria-hidden className={cn("size-4 shrink-0", !picked && "invisible")} />
                      <span className="min-w-0 flex-1 truncate">{option.tag.name}</span>
                    </>
                  ) : (
                    <>
                      <PlusIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">Create “{option.name}”</span>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </PopoverContent>
      </Popover>
    </div>
  );
}
