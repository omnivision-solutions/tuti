"use client";

import { useRouter } from "next/navigation";
import { startTransition, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { errorMessage, useTRPCClient } from "@/components/trpc";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";

/**
 * Settings → Integrations' Slack card's action: "Add to Slack" (/api/slack/install), or once connected (`workspace`)
 * Remove, which asks first: the token is deleted, and the workspace is free for another project.
 */
export function SlackAction({ projectSlug, workspace }: { projectSlug: string; workspace: string | null }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startRemoving] = useTransition();
  const add = useRef<HTMLAnchorElement>(null);
  // The workspace the confirm names, kept while it closes over a card that has turned.
  const [named, setNamed] = useState(workspace);
  if (workspace && workspace !== named) {
    setNamed(workspace);
  }
  // The confirm stays mounted whichever the card shows, so it hands focus back itself once it has closed: to Add to
  // Slack when Remove went (removed, or refused because it went meanwhile), or else to Remove. Unmounted with Remove in
  // the render that turns the card, its queued hand-back would come after the page's focus and drop it to the page.
  return (
    <>
      {workspace ? (
        <Button variant="outline" size="sm" className="shrink-0" onClick={() => setOpen(true)}>
          Remove
        </Button>
      ) : (
        <a ref={add} href={`/api/slack/install?${new URLSearchParams({ project: projectSlug })}`} className={buttonVariants({ variant: "outline", size: "sm", className: "shrink-0" })}>
          Add to Slack
        </a>
      )}
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent finalFocus={() => add.current ?? true}>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove Slack?</AlertDialogTitle>
            <AlertDialogDescription>Tuti&apos;s access to {named} is deleted, and another project can add it.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={pending}
              focusableWhenDisabled
              onClick={() =>
                startRemoving(async () => {
                  try {
                    await trpc.slack.remove.mutate({ project: projectSlug });
                  } catch (error) {
                    toast.error(errorMessage(error));
                    // Removed or moved meanwhile (by another admin): the card shows how it is now.
                    startTransition(() => setOpen(false));
                    router.refresh();
                    return;
                  }
                  startTransition(() => setOpen(false));
                  toast.success("Slack removed");
                  router.refresh();
                })
              }
            >
              Remove
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
