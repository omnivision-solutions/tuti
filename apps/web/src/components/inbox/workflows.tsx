"use client";

import { cn } from "cn";
import { ArrowRightIcon, GripVerticalIcon, type LucideIcon, MessageSquarePlusIcon, MoreHorizontalIcon, PlusIcon, ReplyIcon, ShieldIcon, SparklesIcon, UserIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type DragEvent, Fragment, type ReactNode, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { OFF_FOR } from "@/components/inbox/ai-first-settings";
import { InfoTip } from "@/components/settings-card";
import { errorMessage, useInOrder, useTRPCClient } from "@/components/trpc";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { TRIGGER_HINTS, TRIGGER_KEYS, type WorkflowAction, type WorkflowCondition, type WorkflowTrigger, workflowSummary } from "@/lib/workflows";
import type { AiFirstSettings } from "@/server/operations/ai-first";

export type WorkflowRow = { id: string; name: string; trigger: WorkflowTrigger; position: number; enabled: boolean; conditions: WorkflowCondition[]; actions: WorkflowAction[] };

/** Each trigger's stop on the path: its name, icon, and its list's name for screen readers (and its Add's). */
const GROUPS: Record<WorkflowTrigger, { name: string; icon: LucideIcon; title: string }> = {
  conversation_started: { name: "New conversation", icon: MessageSquarePlusIcon, title: "When a conversation starts" },
  user_replied: { name: "User replies", icon: ReplyIcon, title: "When a user replies" },
  about_to_hand_over: { name: "Before handover", icon: ArrowRightIcon, title: "When a conversation is about to go to a person" },
};

/**
 * A workflow save through tRPC, after the page's saves before it (useInOrder: a switch turned twice, or a move then
 * another, land in the order made, as server actions did); the error to show, if any.
 */
export function useWorkflowSave() {
  const trpc = useTRPCClient();
  const inOrder = useInOrder();
  return (save: (client: typeof trpc) => Promise<unknown>): Promise<{ error?: string }> =>
    inOrder(() => save(trpc)).then(
      () => ({}),
      (error: unknown) => ({ error: errorMessage(error) }),
    );
}

/** The AI answers first row's line: where it's on, or what keeps it off. */
function aiFirstLine(aiFirst: AiFirstSettings | null) {
  if (!aiFirst) {
    return OFF_FOR.no_ai_answers;
  }
  const on = [aiFirst.widget && "the widget", aiFirst.email && "email"].filter(Boolean).join(" and ");
  if (!on) {
    return "Off";
  }
  return aiFirst.offFor.length > 0 ? `Off for now: ${aiFirst.offFor.map((reason) => OFF_FOR[reason]).join(" · ")}` : `On for ${on}`;
}

/**
 * Settings → Workflows (docs/plan.md, Inbox automation, W9): the path a user's message takes, top to bottom, as a rail
 * of stops: the built-in ones grey and fixed, each trigger's green with its workflows under it and its Add, the team at
 * the end. Each stop's ⓘ says what it does. The spam filter's settings (`spam`) are its stop's (ST17); Tuti AI's stop
 * opens its settings (`aiFirst`: AI answers first's, W14), null where the server has no AI answers.
 */
export function Workflows({
  projectSlug,
  workflows,
  groupNames,
  aiFirst,
  spam,
  spamStatus,
}: {
  projectSlug: string;
  workflows: WorkflowRow[];
  groupNames: Record<string, string>;
  aiFirst: AiFirstSettings | null;
  spam: ReactNode;
  /** The spam filter's line while it's folded: its rules and its AI check. */
  spamStatus: string;
}) {
  // Folded, so the team's workflows come first; opened by its Edit, or a link to it (the old Spam page's address, or
  // Settings search's: the client's navigation, with no hashchange and no new mount, so its click says so). Kept
  // mounted while folded: the guidance saves with the page's "Save changes".
  const [spamOpen, setSpamOpen] = useState(false);
  useEffect(() => {
    const at = (url: URL) => url.pathname === location.pathname && url.hash === "#spam" && setSpamOpen(true);
    at(new URL(location.href));
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (link instanceof HTMLAnchorElement) {
        at(new URL(link.href));
      }
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);
  const toggleSpam = () => {
    // Not folded over unsaved guidance: its change, and a failed save's error, would be out of sight.
    const guidance = document.getElementById("spam-guidance");
    if (spamOpen && guidance instanceof HTMLTextAreaElement && guidance.value !== guidance.defaultValue) {
      toast("Save your changes first");
      return;
    }
    setSpamOpen(!spamOpen);
  };
  return (
    <ol className="relative flex flex-col gap-3 pl-11 before:absolute before:inset-y-5 before:left-[15px] before:w-0.5 before:bg-border">
      <Stop
        id="spam"
        icon={ShieldIcon}
        name="Spam filter"
        info="Stops spam before your workflows run."
        status={spamOpen ? undefined : spamStatus}
        action={
          <Button variant="outline" size="sm" aria-label={spamOpen ? "Done with spam filter settings" : "Edit spam filter settings"} aria-expanded={spamOpen} aria-controls="spam-settings" onClick={toggleSpam}>
            {spamOpen ? "Done" : "Edit"}
          </Button>
        }
      >
        <div id="spam-settings" hidden={!spamOpen} className="flex flex-col gap-8 pt-2">
          {spam}
        </div>
      </Stop>
      {TRIGGER_KEYS.map((trigger) => (
        <Fragment key={trigger}>
          {/* After the message triggers, as the AI answers once they've run, and before the handover's. */}
          {trigger === "about_to_hand_over" && (
            <Stop
              icon={SparklesIcon}
              name="Tuti AI answers first"
              info="Tuti AI replies first and hands your team what it can't answer."
              status={aiFirstLine(aiFirst)}
              action={
                aiFirst && (
                  <Link href={`/app/${projectSlug}/settings/answers#where`} aria-label="Open Tuti AI answers first settings" className={buttonVariants({ variant: "outline", size: "sm" })}>
                    Open
                  </Link>
                )
              }
            />
          )}
          <Group projectSlug={projectSlug} trigger={trigger} workflows={workflows.filter((workflow) => workflow.trigger === trigger)} groupNames={groupNames} />
        </Fragment>
      ))}
      <Stop icon={UserIcon} name="Your team" info="Moves the conversation to your inbox and notifies you." end />
    </ol>
  );
}

/**
 * A stop on the path: its dot on the rail (grey for a built-in step, green where the team's workflows go, filled for
 * the end), its name with an ⓘ, a short status beside it, its action at the right, and what it holds under it.
 */
function Stop({
  id,
  icon: Icon,
  name,
  info,
  status,
  action,
  yours = false,
  end = false,
  children,
}: {
  id?: string;
  icon: LucideIcon;
  name: string;
  info: string;
  status?: string;
  action?: ReactNode;
  yours?: boolean;
  end?: boolean;
  children?: ReactNode;
}) {
  return (
    <li id={id} className="relative flex flex-col gap-2">
      <span
        aria-hidden
        className={cn(
          "absolute top-1.5 -left-11 grid size-8 place-items-center rounded-full ring-4 ring-card",
          end ? "bg-primary text-primary-foreground" : yours ? "bg-soft text-soft-foreground outline outline-primary" : "bg-muted text-muted-foreground",
        )}
      >
        <Icon className="size-4" />
      </span>
      <div className="flex min-h-11 items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
          <h2 className="font-semibold">{name}</h2>
          <InfoTip label={`About ${name}`}>{info}</InfoTip>
          {status && <span className="basis-full text-sm text-muted-foreground sm:basis-auto">{status}</span>}
        </div>
        {action}
      </div>
      {children}
    </li>
  );
}

/**
 * A trigger's workflows, top to bottom: dragged within the group (from a mouse; on phones the handle isn't there) or
 * moved from a row's menu (Move up, Move down), the order shown at once and kept until the page has it.
 */
function Group({ projectSlug, trigger, workflows, groupNames }: { projectSlug: string; trigger: WorkflowTrigger; workflows: WorkflowRow[]; groupNames: Record<string, string> }) {
  const { name, icon, title } = GROUPS[trigger];
  const ids = workflows.map((workflow) => workflow.id);
  // The order moved to, until the page comes back with it (or a teammate's change).
  const [moved, setMoved] = useState<string[] | null>(null);
  const [seen, setSeen] = useState(ids.join());
  if (seen !== ids.join()) {
    setSeen(ids.join());
    setMoved(null);
  }
  const order = moved ?? ids;
  const byId = new Map(workflows.map((workflow) => [workflow.id, workflow]));
  const [saving, startSaving] = useTransition();
  const save = useWorkflowSave();
  const router = useRouter();
  const [dragging, setDragging] = useState<string | null>(null);
  // What to focus once the page has the change: a moved row's menu (the menu closed and the row moved), or after a
  // delete its neighbour's (or the group's Add, once it's empty), as the deleted row's is gone. Only where the focus was lost
  // (it's on the page itself): someone who went on to another control while it saved keeps their place.
  const refocus = useRef<string | null>(null);
  const menuId = (id: string) => `workflow-menu-${id}`;
  const addId = `workflows-${trigger}-add`;
  useEffect(() => {
    if (!saving && refocus.current) {
      const active = document.activeElement;
      if (!active || active === document.body) {
        document.getElementById(refocus.current)?.focus();
      }
      refocus.current = null;
    }
  }, [saving, seen]);

  const move = (id: string, to: number, byMenu = false) => {
    const next = order.filter((other) => other !== id);
    next.splice(to, 0, id);
    setMoved(next);
    refocus.current = byMenu ? menuId(id) : null;
    // Its place in the whole list, which may hold a workflow the page doesn't show (one a later release made, while
    // a deploy overlaps the two): the place of the row it's moved onto.
    const position = byId.get(order[to])!.position;
    startSaving(async () => {
      const result = await save((client) => client.workflows.move.mutate({ project: projectSlug, id, position }));
      if (result.error) {
        toast.error(result.error);
        setMoved(null);
        // What may have changed meanwhile (one deleted elsewhere) comes in, as with every save.
        router.refresh();
      } else {
        toast.success(`Moved ${byId.get(id)?.name ?? "the workflow"}`);
        router.refresh();
        // The page has it now: its order, whatever the rows show. After an await a set state is no longer part of the
        // transition, so it's wrapped again, to land with the refreshed page rather than before it (no flash of the old order).
        startSaving(() => setMoved(null));
      }
    });
  };
  const rowOf = (event: DragEvent) => (event.target as Element).closest<HTMLElement>("[data-workflow-id]")?.dataset.workflowId;

  return (
    <Stop
      icon={icon}
      name={name}
      info={TRIGGER_HINTS[trigger]}
      yours
      action={
        <Link
          id={addId}
          href={`/app/${projectSlug}/settings/workflows/new?trigger=${trigger}`}
          aria-label={`Add workflow ${title.charAt(0).toLowerCase()}${title.slice(1)}`}
          className={cn(buttonVariants({ variant: "outline", size: "sm" }), "border-dashed")}
        >
          <PlusIcon />
          Add
        </Link>
      }
    >
      {order.length === 0 && <p className="sr-only">No workflows</p>}
      {order.length > 0 && (
        <ol
          aria-label={title}
          aria-busy={saving}
          className="@container/settings flex flex-col divide-y rounded-xl bg-card ring-1 ring-border"
          onDragStart={(event) => {
            const id = rowOf(event);
            if (saving || !id) {
              event.preventDefault();
              return;
            }
            setDragging(id);
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", id);
          }}
          onDragOver={(event) => {
            if (dragging && rowOf(event)) {
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
            }
          }}
          onDragEnd={() => setDragging(null)}
          onDrop={(event) => {
            event.preventDefault();
            const over = rowOf(event);
            setDragging(null);
            if (dragging && over && over !== dragging) move(dragging, order.indexOf(over));
          }}
        >
          {order.flatMap((id, at) => {
            const workflow = byId.get(id);
            return workflow
              ? [
                  <Row
                    key={id}
                    projectSlug={projectSlug}
                    workflow={workflow}
                    summary={workflowSummary(workflow, groupNames)}
                    menuId={menuId(id)}
                    dragging={dragging === id}
                    saving={saving}
                    up={at > 0 ? () => move(id, at - 1, true) : undefined}
                    down={at < order.length - 1 ? () => move(id, at + 1, true) : undefined}
                    onDelete={(sent) => {
                      const neighbour = order[at + 1] ?? order[at - 1];
                      refocus.current = !sent ? null : neighbour ? menuId(neighbour) : addId;
                    }}
                  />,
                ]
              : [];
          })}
        </ol>
      )}
    </Stop>
  );
}

/** A workflow: its name and summary, its switch (saving as it's changed), and Move up, Move down and Delete under its ⋯. */
function Row({
  projectSlug,
  workflow,
  summary,
  menuId,
  dragging,
  saving,
  up,
  down,
  onDelete,
}: {
  projectSlug: string;
  workflow: WorkflowRow;
  summary: string;
  menuId: string;
  dragging: boolean;
  saving: boolean;
  up?: () => void;
  down?: () => void;
  /** Called as its delete is sent (`true`; where the focus goes once it's gone) and if it's refused (`false`). */
  onDelete: (sent: boolean) => void;
}) {
  // The switch as turned, until the page has it: never disabled or drawn again meanwhile, so it keeps the focus.
  // Kept while any turn saves (the transition covers each save and the page it brings): turned twice quickly, the
  // first save's page mustn't show its state between. Then the page's, whatever it says (a teammate's turn too).
  const [turned, setTurned] = useState<boolean | null>(null);
  const [switching, startSwitching] = useTransition();
  if (turned !== null && !switching) {
    setTurned(null);
  }
  const [confirming, setConfirming] = useState(false);
  const [deleting, startDeleting] = useTransition();
  const save = useWorkflowSave();
  const router = useRouter();
  const switchId = `workflow-on-${workflow.id}`;
  return (
    <li
      draggable={!saving}
      data-workflow-id={workflow.id}
      data-dragging={dragging || undefined}
      className="flex items-center gap-3 px-4 py-3 data-[dragging]:opacity-50 @min-[34rem]/settings:cursor-grab @min-[34rem]/settings:px-5"
    >
      {/* Only a hint that the row drags: the menu's Move up and Move down do it from a keyboard, and on phones. */}
      <GripVerticalIcon aria-hidden className="hidden size-4 shrink-0 text-muted-foreground @min-[34rem]/settings:block" />
      <div className="flex min-w-0 flex-1 flex-col">
        {/* The row's title, opening its editor; not the switch's label: a click on it mustn't turn a live workflow off. */}
        <Link id={`${switchId}-name`} href={`/app/${projectSlug}/settings/workflows/${workflow.id}`} className="self-start font-medium break-words hover:underline">
          {workflow.name}
        </Link>
        <span id={`${switchId}-description`} className="text-sm break-words text-muted-foreground">
          {summary}
        </span>
      </div>
      <Switch
        id={switchId}
        aria-labelledby={`${switchId}-name`}
        aria-describedby={`${switchId}-description`}
        checked={turned ?? workflow.enabled}
        onChange={(event) => {
          const on = event.currentTarget.checked;
          setTurned(on);
          startSwitching(async () => {
            const result = await save((client) => client.workflows.update.mutate({ project: projectSlug, id: workflow.id, enabled: on }));
            if (result.error) {
              toast.error(result.error);
              setTurned(null);
              // What may have changed meanwhile (this one deleted elsewhere) comes in, as with every save.
              router.refresh();
            } else {
              toast.success(`${workflow.name} turned ${on ? "on" : "off"}`);
              router.refresh();
            }
          });
        }}
      />
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <DropdownMenu>
          <DropdownMenuTrigger id={menuId} disabled={saving} render={<Button variant="ghost" size="icon-sm" focusableWhenDisabled aria-label={`Actions for ${workflow.name}`} />}>
            <MoreHorizontalIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto min-w-36">
            <DropdownMenuItem onClick={up} disabled={!up}>
              Move up
            </DropdownMenuItem>
            <DropdownMenuItem onClick={down} disabled={!down}>
              Move down
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => setConfirming(true)}>
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">Delete {workflow.name}?</AlertDialogTitle>
            <AlertDialogDescription>It stops running for new messages. The notes it left in conversations stay.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={deleting}
              focusableWhenDisabled
              onClick={() =>
                startDeleting(async () => {
                  onDelete(true);
                  const result = await save((client) => client.workflows.delete.mutate({ project: projectSlug, id: workflow.id }));
                  if (result.error) {
                    toast.error(result.error);
                    onDelete(false);
                    router.refresh();
                  } else {
                    setConfirming(false);
                    toast.success(`Deleted ${workflow.name}`);
                    router.refresh();
                  }
                })
              }
            >
              Delete
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}
