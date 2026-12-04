"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect, useRef, useState, useTransition } from "react";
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
  const removed = useRef(false);
  const add = useRef<HTMLAnchorElement>(null);
  // Removed: focus on Add to Slack, which took Remove's place. Queued: the confirm leaving in the same render has queued
  // handing focus back to Remove, gone by then, which would otherwise come after this and drop it to the page.
  useEffect(() => {
    if (!workspace && removed.current) {
      removed.current = false;
      queueMicrotask(() => add.current?.focus());
    }
  }, [workspace]);
  if (!workspace) {
    return (
      <a ref={add} href={`/api/slack/install?${new URLSearchParams({ project: projectSlug })}`} className={buttonVariants({ variant: "outline", size: "sm", className: "shrink-0" })}>
        Add to Slack
      </a>
    );
  }
  return (
    <>
      <Button variant="outline" size="sm" className="shrink-0" onClick={() => setOpen(true)}>
        Remove
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove Slack?</AlertDialogTitle>
            <AlertDialogDescription>Tuti&apos;s access to {workspace} is deleted, and another project can add it.</AlertDialogDescription>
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
                    // Removed or moved meanwhile (by another admin): the card shows how it is now, with focus on Add to
                    // Slack if it turned (still connected, it stays on Remove).
                    removed.current = true;
                    startTransition(() => setOpen(false));
                    router.refresh();
                    return;
                  }
                  removed.current = true;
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
