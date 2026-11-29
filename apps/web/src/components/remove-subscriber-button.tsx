"use client";

import { useRouter } from "next/navigation";
import { startTransition as commit, useRef, useState, useTransition } from "react";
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

/** Users → Subscribers' Remove: stops the changelog's emails to one address, after asking. */
export function RemoveSubscriberButton({ projectSlug, email }: { projectSlug: string; email: string }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const client = useTRPCClient();
  const router = useRouter();
  // Removed, the row has no Remove to return to: the search box takes focus instead of the page's top.
  const removed = useRef(false);
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)} aria-label={`Remove ${email}`}>
        Remove
      </Button>
      <AlertDialogContent finalFocus={() => (removed.current ? document.getElementById("subscribers-search") : true)}>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">Remove {email}?</AlertDialogTitle>
          <AlertDialogDescription>
            They stop getting your changelog by email, and any link to confirm it stops working.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            disabled={pending}
            // Focus stays on it while it works, and if it fails.
            focusableWhenDisabled
            onClick={() =>
              startTransition(async () => {
                // Through /api/trpc (changelogSubscribers.remove): one address, its own row, so no other save waits on it.
                const result: { error?: string } = await client.changelogSubscribers.remove.mutate({ project: projectSlug, emails: [email] }).then(
                  () => ({}),
                  (error: unknown) => ({ error: errorMessage(error) }),
                );
                if (result.error) {
                  toast.error(result.error);
                  return;
                }
                // Closed with the list read again, in one commit: the dialog never closes over the row still there.
                commit(() => {
                  removed.current = true;
                  setOpen(false);
                  router.refresh();
                });
                toast.success(`${email} removed`);
              })
            }
          >
            Remove subscriber
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
