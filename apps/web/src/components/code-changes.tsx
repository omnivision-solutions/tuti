"use client";

import { cn } from "cn";
import { useRouter } from "next/navigation";
import { type ReactNode, useState, useTransition } from "react";
import { toast } from "sonner";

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
import { useAutopilotActions } from "@/components/autopilot-actions";
import { Button } from "@/components/ui/button";
import { completingWarning } from "@/lib/autopilot-words";

/** "Analyse anyway" (nothing to do), "Analyse again" (failed) or "Resume" (paused, out of credits). */
export function AnalyseCodeChangeButton({
  projectSlug,
  codeChangeId,
  label,
  onDone,
  disabled = false,
  queued,
}: {
  projectSlug: string;
  codeChangeId: string;
  label: string;
  onDone?: () => void;
  /** Off for now (already being analysed), still focusable. */
  disabled?: boolean;
  /** Said when it's only queued (on Hatchet the job runs later), instead of "Analysed". */
  queued?: string;
}) {
  const router = useRouter();
  const actions = useAutopilotActions(projectSlug);
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending || disabled}
      focusableWhenDisabled
      onClick={() =>
        startTransition(async () => {
          const result = await actions.analyse(codeChangeId);
          if (result.error) {
            toast.error(result.error);
          } else {
            toast.success(result.queued && queued ? queued : "Analysed");
            onDone?.();
            // Its notice and button as they are now (analysing, or done).
            router.refresh();
          }
        })
      }
    >
      {pending ? "Analysing…" : label}
    </Button>
  );
}

/** "Resume all": every merged pull request Autopilot paused for want of credits (Home's Blocked lane; `primary` when it leads the page). */
export function ResumeAllButton({ projectSlug, primary = false }: { projectSlug: string; primary?: boolean }) {
  const router = useRouter();
  const actions = useAutopilotActions(projectSlug);
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant={primary ? "default" : "outline"}
      size={primary ? "default" : "sm"}
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await actions.resume();
          if (result.error) {
            toast.error(result.error);
            return;
          }
          if (result.failed) {
            toast.warning(`Resumed; ${result.failed === 1 ? "1 analysis" : `${result.failed} analyses`} stopped. See Code changes.`);
          } else {
            toast.success("Resumed");
          }
          // Home's Blocked lane as it is now.
          router.refresh();
        })
      }
    >
      {pending ? "Resuming…" : "Resume all"}
    </Button>
  );
}

/**
 * Publish now and Stop for scheduled updates (one on the review page; a change's on Home): they go out
 * at once, or wait for the team. One that emails people (completing a post) asks first.
 */
/** `emails` and `posts`: the people and posts completing them emails (0 and 0 when none do). */
export function ScheduledButtons({
  projectSlug,
  actionIds,
  emails,
  posts,
  before,
  disabled = false,
  className,
  warning,
  quietStop = false,
}: {
  projectSlug: string;
  actionIds: string[];
  emails: number;
  posts: number;
  /** What its confirm says instead of completing's (a progress update's). */
  warning?: string;
  /** Before Stop, as part of the same bar (a review's Dismiss), off while Stop or Publish now runs (`busy`). */
  before?: (busy: boolean) => ReactNode;
  /** While the rest of the bar works (a Dismiss under way). */
  disabled?: boolean;
  /** The buttons' row. */
  className?: string;
  /** Stop as a plain text button beside Publish now (Home's rows). */
  quietStop?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [asking, setAsking] = useState(false);
  const one = actionIds.length === 1;
  const actions = useAutopilotActions(projectSlug);
  const run = (act: (ids: string[]) => Promise<{ error?: string }>, done: string) =>
    startTransition(async () => {
      const result = await act(actionIds);
      setAsking(false);
      if (result.error) {
        toast.error(result.error);
      } else {
        toast.success(done);
      }
      router.refresh();
    });
  const publish = () => run(actions.publishNow, "Published");
  return (
    <div className={cn("flex gap-2", className)}>
      {before?.(pending)}
      <Button variant={quietStop ? "ghost" : "outline"} size="sm" disabled={pending || disabled} focusableWhenDisabled onClick={() => run(actions.stop, one ? "Stopped: it waits for you" : "Stopped: they wait for you")}>
        Stop
      </Button>
      <Button variant="outline" size="sm" disabled={pending || disabled} focusableWhenDisabled onClick={() => (emails > 0 ? setAsking(true) : publish())}>
        Publish now
      </Button>
      <AlertDialog open={asking} onOpenChange={(open) => !pending && setAsking(open)}>
        <AlertDialogContent closeDisabled={pending}>
          <AlertDialogHeader>
            <AlertDialogTitle>{one ? "Publish it now?" : "Publish them now?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {warning ?? completingWarning(posts, emails)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={pending} focusableWhenDisabled onClick={publish}>
              Publish now
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
