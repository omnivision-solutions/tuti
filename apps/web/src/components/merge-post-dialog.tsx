"use client";

import type { PostVisibility } from "@tuti/db";
import { MergeIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ComponentProps, useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { type PickablePost, PostPicker } from "@/components/post-picker";
import { mergeExposure } from "@/lib/visibility-labels";
import { useRefreshingSave } from "@/components/refreshing-save";

/** Team-only: pick the original post and merge this one into it. */
export function MergePostDialog({
  projectSlug,
  post,
  candidates,
  open: given,
  onOpenChange,
  triggerClassName,
  finalFocus,
}: {
  projectSlug: string;
  post: { id: string; number: number; title: string; visibility?: PostVisibility; authorId?: string };
  candidates: PickablePost[];
  /** Opened from elsewhere too (a menu's item, PostActions on phones). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  triggerClassName?: string;
  /** Where focus goes as it closes, when that's not its own button (hidden where a menu opened it). */
  finalFocus?: ComponentProps<typeof DialogContent>["finalFocus"];
}) {
  const router = useRouter();
  const [own, setOwn] = useState(false);
  const open = given ?? own;
  const setOpen = onOpenChange ?? setOwn;
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<PickablePost>();
  const [pending, startTransition] = useTransition();
  const { client, save } = useRefreshingSave();

  const close = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setTarget(undefined);
      setQuery("");
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogTrigger render={<Button variant="outline" size="sm" className={triggerClassName} />}>
        <MergeIcon />
        Merge into…
      </DialogTrigger>
      <DialogContent finalFocus={finalFocus}>
        {!target ? (
          <>
            <DialogHeader>
              <DialogTitle>Merge #{post.number} into…</DialogTitle>
              <DialogDescription>Pick the post this one duplicates.</DialogDescription>
            </DialogHeader>
            <PostPicker candidates={candidates} query={query} onQueryChange={setQuery} onPick={setTarget} />
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>
                Merge #{post.number} into #{target.number}?
              </DialogTitle>
              <DialogDescription>
                “{post.title}” will be merged into “{target.title}”. Its votes (counted once per person) and comments
                move over, and its link will point to #{target.number}. This can&apos;t be undone.
                {mergeExposure(post, target, target.number) && <> {mergeExposure(post, target, target.number)}</>}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setTarget(undefined)} disabled={pending}>
                Back
              </Button>
              <Button
                disabled={pending}
                onClick={() =>
                  startTransition(async () => {
                    const result = await save(() => client.posts.merge.mutate({ project: projectSlug, number: post.number, into: target.number }));
                    if (result.error) {
                      toast.error(result.error);
                      return;
                    }
                    toast.success(`Merged into #${target.number}`);
                    close(false);
                    router.push(`/app/${projectSlug}/p/${target.number}`);
                  })
                }
              >
                Merge
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
