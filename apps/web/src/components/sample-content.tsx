"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { errorMessage, useTRPCClient } from "@/components/trpc";

/** Home's "Add sample content" (server/sample-content.ts): one click, the empty Home's main action. */
export function AddSampleContent({ projectSlug }: { projectSlug: string }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      disabled={pending}
      focusableWhenDisabled
      onClick={() =>
        startTransition(async () => {
          try {
            await trpc.sampleContent.add.mutate({ project: projectSlug });
          } catch (error) {
            toast.error(errorMessage(error));
            return;
          }
          toast.success("Sample content added");
          router.refresh();
        })
      }
    >
      {pending ? "Adding…" : "Add sample content"}
    </Button>
  );
}

/** Home's "Remove sample content": it can't be undone, and takes what the team added to sample items, so it asks first. */
export function RemoveSampleContent({ projectSlug }: { projectSlug: string }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        Remove sample content
      </Button>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove the sample content?</AlertDialogTitle>
          <AlertDialogDescription>
            Everything labelled Sample is deleted, with any changes to it and every vote, comment and reply on it, yours and your users&apos;. Your own posts, articles and updates stay.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                try {
                  await trpc.sampleContent.remove.mutate({ project: projectSlug });
                } catch (error) {
                  toast.error(errorMessage(error));
                  return;
                }
                toast.success("Sample content removed");
                // Closed with the refresh that takes the samples away: its button stays on, so closed first it could be
                // opened again on a Home still showing them (#1307).
                startTransition(() => setOpen(false));
                router.refresh();
              })
            }
          >
            {pending ? "Removing…" : "Remove sample content"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
