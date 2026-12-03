"use client";

import { MoreHorizontalIcon, PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { SettingsCard } from "@/components/settings-card";
import { SettingsPane } from "@/components/settings-pane";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { count } from "@/lib/usage-format";

type Tag = { id: string; name: string; posts: number };

const ROW = "flex items-center gap-3 px-4 py-3 @min-[34rem]/settings:px-5";

/** Settings → Tags (docs/plan.md, Tags on feedback posts, TG2): the project's tags with their posts, "Add tag", and each one's Rename (in its row) and Delete. */
export function TagSettings({ projectSlug, tags }: { projectSlug: string; tags: Tag[] }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Tag | null>(null);
  const [pending, startTransition] = useTransition();

  /** Runs a save, then closes what it came from with the refresh (one commit: never the old list after the form goes). */
  const save = (run: () => Promise<string>, done: () => void) =>
    startTransition(async () => {
      try {
        toast.success(await run());
      } catch (error) {
        toast.error(errorMessage(error));
        return;
      }
      startTransition(() => {
        done();
        router.refresh();
      });
    });

  const add = (name: string) =>
    save(async () => {
      const tag = await trpc.tags.create.mutate({ project: projectSlug, name });
      // A name there already (whatever its case) comes back as that tag.
      return tags.some((other) => other.id === tag.id) ? `${tag.name} is a tag already` : `${tag.name} added`;
    }, () => setAdding(false));

  return (
    <SettingsPane
      title="Tags"
      actions={
        <Button variant="outline" size="sm" disabled={adding} onClick={() => setAdding(true)}>
          <PlusIcon aria-hidden /> Add tag
        </Button>
      }
    >
      <SettingsCard>
        {adding && <NameForm label="New tag" pending={pending} onSave={add} onCancel={() => setAdding(false)} />}
        {tags.length === 0 && !adding ? (
          <p className="px-4 py-3.5 text-sm text-muted-foreground @min-[34rem]/settings:px-5">No tags yet</p>
        ) : (
          <ul aria-label="Tags" className="flex flex-col divide-y">
            {tags.map((tag) =>
              renaming === tag.id ? (
                <li key={tag.id}>
                  <NameForm
                    label={`Rename ${tag.name}`}
                    initial={tag.name}
                    pending={pending}
                    onCancel={() => setRenaming(null)}
                    onSave={(name) =>
                      save(async () => {
                        await trpc.tags.update.mutate({ project: projectSlug, id: tag.id, name });
                        return "Tag renamed";
                      }, () => setRenaming(null))
                    }
                  />
                </li>
              ) : (
                <li key={tag.id} className={ROW}>
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="font-medium break-words">{tag.name}</span>
                    <span className="text-sm text-muted-foreground">{`${count(tag.posts)} ${tag.posts === 1 ? "post" : "posts"}`}</span>
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" disabled={pending} focusableWhenDisabled aria-label={`Actions for ${tag.name}`} />}>
                      <MoreHorizontalIcon />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-auto min-w-32">
                      <DropdownMenuItem onClick={() => setRenaming(tag.id)}>Rename</DropdownMenuItem>
                      <DropdownMenuItem variant="destructive" onClick={() => setDeleting(tag)}>
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              ),
            )}
          </ul>
        )}
      </SettingsCard>
      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && !pending && setDeleting(null)}>
        <AlertDialogContent closeDisabled={pending}>
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">Delete {deleting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>It comes off its posts; they keep everything else.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={pending}
              onClick={() =>
                deleting &&
                save(async () => {
                  await trpc.tags.delete.mutate({ project: projectSlug, id: deleting.id });
                  return `${deleting.name} deleted`;
                }, () => setDeleting(null))
              }
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsPane>
  );
}

/** A tag's name being written, in its row: Enter or Save saves, Escape or Cancel leaves it. */
function NameForm({ label, initial = "", pending, onSave, onCancel }: { label: string; initial?: string; pending: boolean; onSave: (name: string) => void; onCancel: () => void }) {
  const [name, setName] = useState(initial);
  return (
    <form
      className={`${ROW} flex-wrap`}
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim() && !pending) onSave(name.trim());
      }}
    >
      <Input
        aria-label={label}
        value={name}
        maxLength={40}
        placeholder="Billing"
        autoFocus
        readOnly={pending}
        className="min-w-40 flex-1"
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => event.key === "Escape" && onCancel()}
      />
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="sm" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={pending || !name.trim()} focusableWhenDisabled>
          {pending ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}
