"use client";

import { CheckIcon, XIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { startTransition as commit, useEffect, useRef, useState, useTransition } from "react";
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

/**
 * A held post's row in Feedback's list: Approve (posts.approve publishes it as if new) and Reject (posts.reject deletes
 * it, after asking). Either way the list is read again in the same transition, and once the row is gone focus goes to
 * the next row's Approve (else the one before's), or with none left to the list's current pill: never lost to the page.
 */
export function HeldPostActions({ projectSlug, number, title }: { projectSlug: string; number: number; title: string }) {
  const client = useTRPCClient();
  const router = useRouter();
  const [approving, startApprove] = useTransition();
  const [rejecting, startReject] = useTransition();
  const [asking, setAsking] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // Where focus goes once this row's gone, found as it's acted on (its row is gone by then).
  const handOff = useRef<(() => HTMLElement | null) | null>(null);
  const acted = () => {
    const row = ref.current?.closest("li");
    const near = row?.nextElementSibling ?? row?.previousElementSibling;
    handOff.current = () =>
      near?.querySelector<HTMLElement>("[data-approve]") ?? near?.querySelector<HTMLElement>("a") ?? document.querySelector<HTMLElement>('nav[aria-label="Statuses"] [aria-current="page"]');
  };
  // Approved: unmounted with its row. Focus was on it, so it would be lost to the page.
  useEffect(
    () => () => {
      const to = handOff.current;
      if (to) {
        setTimeout(() => {
          if (!document.activeElement || document.activeElement === document.body) {
            to()?.focus();
          }
        });
      }
    },
    [],
  );

  const approve = () =>
    startApprove(async () => {
      acted();
      const error = await client.posts.approve.mutate({ project: projectSlug, number }).then(
        () => null,
        (failed: unknown) => errorMessage(failed),
      );
      if (error) {
        handOff.current = null;
        toast.error(error);
        return;
      }
      startApprove(() => router.refresh());
      toast.success("Post approved");
    });

  const reject = () =>
    startReject(async () => {
      acted();
      const error = await client.posts.reject.mutate({ project: projectSlug, number }).then(
        () => null,
        (failed: unknown) => errorMessage(failed),
      );
      if (error) {
        handOff.current = null;
        toast.error(error);
        return;
      }
      // Closed with the list read again, in one commit: the dialog never closes over the row still there.
      commit(() => {
        setAsking(false);
        router.refresh();
      });
      toast.success("Post rejected");
    });

  return (
    <div ref={ref} className="flex items-center gap-1">
      <Button data-approve size="sm" disabled={approving || rejecting} focusableWhenDisabled onClick={approve} aria-label={`Approve ${title}`} className="max-sm:size-8 max-sm:px-0">
        <CheckIcon />
        <span className="max-sm:sr-only">Approve</span>
      </Button>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <Button variant="outline" size="sm" disabled={approving} onClick={() => setAsking(true)} aria-label={`Reject ${title}`} className="max-sm:size-8 max-sm:px-0">
          <XIcon />
          <span className="max-sm:sr-only">Reject</span>
        </Button>
        {/* Rejected, the row (and Reject) is gone: the dialog hands focus on instead. */}
        <AlertDialogContent finalFocus={() => handOff.current?.() ?? true}>
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">Reject “{title}”?</AlertDialogTitle>
            <AlertDialogDescription>The post is deleted with its votes and comments.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button variant="destructive" disabled={rejecting} focusableWhenDisabled onClick={reject}>
              Reject post
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
