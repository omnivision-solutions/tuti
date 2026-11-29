"use client";

import type { TeamRole } from "@tuti/db";
import { MoreHorizontalIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useOptimistic, useState, useTransition } from "react";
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
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { errorMessage, useInOrder, useTRPCClient } from "@/components/trpc";
import { ROLE_LABELS } from "@/lib/roles";

/** A member's role on their row, for whoever may change it: the roles they may give, saved as one is picked. */
export function MemberRoleSelect({ projectSlug, memberId, name, role, assignable }: { projectSlug: string; memberId: string; name: string; role: TeamRole; assignable: TeamRole[] }) {
  const [pending, startTransition] = useTransition();
  const trpc = useTRPCClient();
  const router = useRouter();
  // The page's queue: role changes on different rows land in the order made, as server actions did.
  const inOrder = useInOrder();
  // The role picked shows while it saves, and goes back to the saved one if that fails.
  const [shown, setShown] = useOptimistic(role);
  return (
    <Select
      items={ROLE_LABELS}
      value={shown}
      // Not disabled while it saves: focus comes back to it once its list closes. A pick made meanwhile is ignored.
      onValueChange={(value) => {
        if (value === shown || pending) {
          return;
        }
        startTransition(async () => {
          setShown(value as TeamRole);
          let cancelledInvites: number | undefined;
          try {
            ({ cancelledInvites } = await inOrder(() => trpc.team.changeRole.mutate({ project: projectSlug, memberId, role: value as TeamRole })));
          } catch (error) {
            toast.error(errorMessage(error));
            // What's saved now (a teammate's change, say) comes in.
            router.refresh();
            return;
          }
          {
            const n = cancelledInvites ?? 0;
            const cancelled =
              n === 1
                ? ". The invite they sent for a role they can't give any more was cancelled."
                : n > 1
                  ? `. The ${n} invites they sent for roles they can't give any more were cancelled.`
                  : "";
            toast.success(`Role changed to ${ROLE_LABELS[value as TeamRole]}${cancelled}`);
            router.refresh();
          }
        });
      }}
    >
      <SelectTrigger className="w-30" aria-label={`Role of ${name}`} aria-busy={pending}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {assignable.map((r) => (
          <SelectItem key={r} value={r}>
            {ROLE_LABELS[r]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * A member's ⋯ menu. Someone else's: Remove, which asks first. Your own (`leave`): Leave project, which asks first too,
 * or says why you can't while you're the only owner (a project always keeps one).
 */
export function MemberActions({
  projectSlug,
  memberId,
  name,
  leave,
}: {
  projectSlug: string;
  memberId: string;
  name: string;
  leave?: { projectName: string; onlyOwner: boolean };
}) {
  const [pending, startTransition] = useTransition();
  const [asking, setAsking] = useState(false);
  const trpc = useTRPCClient();
  const router = useRouter();
  const inOrder = useInOrder();

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" disabled={pending} aria-label={`Actions for ${name}`} />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-40">
          <DropdownMenuItem variant="destructive" onClick={() => setAsking(true)}>
            {leave ? "Leave project" : "Remove"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        {leave?.onlyOwner ? (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>You&apos;re the only owner</AlertDialogTitle>
              <AlertDialogDescription>To leave, make someone else an owner first.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>OK</AlertDialogCancel>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{leave ? `Leave ${leave.projectName}?` : `Remove ${name}?`}</AlertDialogTitle>
              <AlertDialogDescription>
                {leave
                  ? "The API keys you created for it stop working, the invites you sent are cancelled, and you'll need a new invite to come back."
                  : "They lose access to this project right away, the API keys they created stop working, and the invites they sent are cancelled. You can invite them again later."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() =>
                  startTransition(async () => {
                    try {
                      await inOrder(() => (leave ? trpc.team.leave.mutate({ project: projectSlug }) : trpc.team.remove.mutate({ project: projectSlug, memberId })));
                    } catch (error) {
                      toast.error(errorMessage(error));
                      router.refresh();
                      return;
                    }
                    if (leave) {
                      // Off the team: to your projects, whose list (the /app layout's) is read again.
                      router.replace("/app");
                      router.refresh();
                      return;
                    }
                    toast.success(`${name} removed`);
                    router.refresh();
                  })
                }
              >
                {leave ? "Leave" : "Remove"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </>
  );
}
