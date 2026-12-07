"use client";

import { MoreHorizontalIcon, PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { SettingsCard } from "@/components/settings-card";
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
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { count } from "@/lib/usage-format";

type Tag = { id: string; name: string; posts: number };

const ROW = "flex items-center gap-3 px-4 py-3 @min-[34rem]/settings:px-5";
const ADD_ID = "add-tag";
const actionsId = (tag: Tag) => `tag-${tag.id}-actions`;

/** Boards & tags' Tags card (docs/plan.md, Tags on feedback posts, TG2): the project's tags with their posts, "Add tag", and each one's Rename (in its row) and Delete. */
export function TagSettings({ projectSlug, tags }: { projectSlug: string; tags: Tag[] }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  // The tag the dialog is for, kept while it closes (its title stays whole).
  const [deleting, setDeleting] = useState<{ tag: Tag; open: boolean } | null>(null);
  const deleted = useRef(false);
  const [pending, startTransition] = useTransition();
  // A form closed takes its focused field with it: focus goes back to what opened it.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (focusNext.current) {
      document.getElementById(focusNext.current)?.focus();
      focusNext.current = null;
    }
  });
  const closeRename = (tag: Tag) => {
    focusNext.current = actionsId(tag);
    setRenaming(null);
  };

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
    <>
      <SettingsCard
        id="tags"
        title="Tags"
        count={tags.length}
        action={
          <Button
            id={ADD_ID}
            variant="outline"
            size="sm"
            // Off while a save runs: opening it closes a rename, which a refusal would leave without its text.
            disabled={pending}
            focusableWhenDisabled
            onClick={() => {
              setRenaming(null);
              setAdding(true);
            }}
          >
            <PlusIcon aria-hidden /> Add tag
          </Button>
        }
      >
        {tags.length === 0 ? (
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
                    onCancel={() => closeRename(tag)}
                    onSave={(name) =>
                      save(async () => {
                        await trpc.tags.update.mutate({ project: projectSlug, id: tag.id, name });
                        return "Tag renamed";
                      }, () => closeRename(tag))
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
                    <DropdownMenuTrigger render={<Button id={actionsId(tag)} variant="ghost" size="icon-sm" disabled={pending} focusableWhenDisabled aria-label={`Actions for ${tag.name}`} />}>
                      <MoreHorizontalIcon />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-auto min-w-32">
                      <DropdownMenuItem onClick={() => setRenaming(tag.id)}>Rename</DropdownMenuItem>
                      <DropdownMenuItem variant="destructive" onClick={() => {
                          deleted.current = false;
                          setDeleting({ tag, open: true });
                        }}>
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
      <Dialog open={adding} onOpenChange={(open) => !pending && setAdding(open)}>
        <DialogContent>{adding && <AddForm pending={pending} onSave={add} onCancel={() => setAdding(false)} />}</DialogContent>
      </Dialog>
      <AlertDialog open={!!deleting?.open} onOpenChange={(open) => !open && !pending && setDeleting((was) => was && { ...was, open: false })}>
        {/* Deleted, its row and ⋯ are gone: focus goes to Add tag. */}
        <AlertDialogContent closeDisabled={pending} finalFocus={() => (deleted.current ? document.getElementById(ADD_ID) : true)}>
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">Delete {deleting?.tag.name}?</AlertDialogTitle>
            <AlertDialogDescription>It comes off its posts; they keep everything else.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={pending}
              focusableWhenDisabled
              onClick={() =>
                deleting &&
                save(async () => {
                  await trpc.tags.delete.mutate({ project: projectSlug, id: deleting.tag.id });
                  return `${deleting.tag.name} deleted`;
                }, () => {
                  deleted.current = true;
                  setDeleting({ ...deleting, open: false });
                })
              }
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** "Add tag"'s dialog: the new tag's name. */
function AddForm({ pending, onSave, onCancel }: { pending: boolean; onSave: (name: string) => void; onCancel: () => void }) {
  const [name, setName] = useState("");
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim() && !pending) onSave(name.trim());
      }}
    >
      <DialogHeader>
        <DialogTitle>Add tag</DialogTitle>
      </DialogHeader>
      <Field>
        <FieldLabel htmlFor="tag-name">Name</FieldLabel>
        <Input id="tag-name" value={name} maxLength={40} placeholder="Billing" autoFocus readOnly={pending} onChange={(event) => setName(event.target.value)} />
      </Field>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending || !name.trim()} focusableWhenDisabled>
          {pending ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** A tag renamed, in its row: Enter or Save saves, Escape or Cancel leaves it. */
function NameForm({ label, initial, pending, onSave, onCancel }: { label: string; initial: string; pending: boolean; onSave: (name: string) => void; onCancel: () => void }) {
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
        onKeyDown={(event) => event.key === "Escape" && !pending && onCancel()}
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
