"use client";

import { useRouter } from "next/navigation";
import { startTransition, useState, useTransition } from "react";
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
import { Button } from "@/components/ui/button";

/** Settings → Integrations' Slack Remove, which asks first: the token is deleted, and the workspace is free for another project. */
export function SlackRemoveButton({ projectSlug, workspace }: { projectSlug: string; workspace: string }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startRemoving] = useTransition();
  return (
    <>
      <Button variant="outline" size="sm" className="shrink-0" onClick={() => setOpen(true)}>
        Remove
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove Slack?</AlertDialogTitle>
            <AlertDialogDescription>{workspace} stops reaching this project, and another project can add it.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={pending}
              onClick={() =>
                startRemoving(async () => {
                  try {
                    await trpc.slack.remove.mutate({ project: projectSlug });
                  } catch (error) {
                    toast.error(errorMessage(error));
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
