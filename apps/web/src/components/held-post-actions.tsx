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
 * A held post's row in Feedback's list or Home's: Approve (posts.approve publishes it as if new) and Reject (posts.reject
 * deletes it, after asking). With `commentId`, a held comment's on that post (comments.approve, comments.reject): Home's
 * row, or the comment on the team's post page. Either way the page is read again in the same transition, and once the row
 * is gone focus goes to the next row's Approve (else the one before's), or with none left to the list's current pill:
 * never lost to the page.
 */
export function HeldPostActions({ projectSlug, number, title, commentId }: { projectSlug: string; number: number; title: string; commentId?: string }) {
  const what = commentId ? "Comment" : "Post";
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
    // The first still on the page (the next row may have gone too, approved meanwhile).
    // On the post page, an approved comment's own Reply first, and the team's reply box last.
    handOff.current = () =>
      [
        commentId ? document.querySelector<HTMLElement>(`[data-comment="${CSS.escape(commentId)}"] button`) : null,
        near?.querySelector<HTMLElement>("[data-approve]"),
        near?.querySelector<HTMLElement>(commentId ? "a, button" : "a"),
      ].find((el) => el?.isConnected) ??
      document.querySelector<HTMLElement>('nav:is([aria-label="Statuses"], [aria-label="Waiting on you"]) [aria-current="page"], [role="textbox"][aria-label="Comment"]') ??
      // Home's last one gone (its pill with it): the section's heading.
      document.querySelector<HTMLElement>('section[aria-label="Waiting on you"] h2');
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
      const error = await (commentId ? client.comments.approve.mutate({ project: projectSlug, number, id: commentId }) : client.posts.approve.mutate({ project: projectSlug, number })).then(
        () => null,
        (failed: unknown) => errorMessage(failed),
      );
      if (error) {
        toast.error(error);
        // Refused as already approved or rejected by someone else, say: the list as it is now.
        startApprove(() => router.refresh());
        return;
      }
      startApprove(() => router.refresh());
      toast.success(`${what} approved`);
    });

  const reject = () =>
    startReject(async () => {
      acted();
      const error = await (commentId ? client.comments.reject.mutate({ project: projectSlug, number, id: commentId }) : client.posts.reject.mutate({ project: projectSlug, number })).then(
        () => null,
        (failed: unknown) => errorMessage(failed),
      );
      if (error) {
        toast.error(error);
        // Refused as already approved or rejected by someone else, say: closed, with the list as it is now.
        commit(() => {
          setAsking(false);
          router.refresh();
        });
        return;
      }
      // Closed with the list read again, in one commit: the dialog never closes over the row still there.
      commit(() => {
        setAsking(false);
        router.refresh();
      });
      toast.success(`${what} rejected`);
    });

  return (
    <div ref={ref} className="flex items-center gap-1">
      <Button data-approve size="sm" disabled={approving || rejecting} focusableWhenDisabled onClick={approve} aria-label={`Approve ${title}`} className="max-sm:size-8 max-sm:px-0">
        <CheckIcon />
        <span className="max-sm:sr-only">Approve</span>
      </Button>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <Button variant="outline" size="sm" disabled={approving} focusableWhenDisabled onClick={() => setAsking(true)} aria-label={`Reject ${title}`} className="max-sm:size-8 max-sm:px-0">
          <XIcon />
          <span className="max-sm:sr-only">Reject</span>
        </Button>
        {/* Rejected, the row (and Reject) is gone: the dialog hands focus on instead; else back to Reject. */}
        <AlertDialogContent finalFocus={() => (ref.current?.isConnected ? true : (handOff.current?.() ?? true))}>
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">{commentId ? "Reject this comment?" : `Reject “${title}”?`}</AlertDialogTitle>
            <AlertDialogDescription>{commentId ? "The comment is deleted. Replies to it stay." : "The post is deleted with its votes and comments."}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button variant="destructive" disabled={rejecting} focusableWhenDisabled onClick={reject}>
              Reject {what.toLowerCase()}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
