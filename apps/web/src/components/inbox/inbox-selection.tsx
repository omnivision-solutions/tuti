"use client";

import { AlarmClockIcon, CheckIcon, CircleAlertIcon, FlagIcon, FlagOffIcon, InboxIcon, RotateCcwIcon, UserIcon, XIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { createContext, type ReactNode, use, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { morning, snoozeTime, type Teammate, TeammateAvatar } from "@/components/inbox/conversation-controls";
import { actOn, refreshAfterAction } from "@/components/inbox/list-keys";
import { STICKY_PANE_HEADER } from "@/components/pane";
import { useFadingRow, useToastsBelow } from "@/components/selection-bar";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { Button } from "@/components/ui/button";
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { eachPost } from "@/lib/each-post";
import { cn } from "@/lib/utils";
import { FADE_AT_MORE } from "@tuti/ui/scrolling-row";

/** A conversation as the selection keeps it: enough to name it and to pick which way each action goes. */
export type PickedConversation = { number: number; label: string; closed: boolean; priority: boolean; snoozed: boolean; /** The blocked address Not spam unblocks (an owner's or admin's, in Spam). */ unblocks: string | null };

type Trpc = ReturnType<typeof useTRPCClient>;
type Change = Omit<Parameters<Trpc["conversations"]["update"]["mutate"]>[0], "project" | "number">;

const Selection = createContext<{
  listed: PickedConversation[];
  picked: PickedConversation[];
  pick: (numbers: number[]) => void;
  /** `range`: from the box last ticked or unticked to this one, all set the same way (Shift+click). */
  toggle: (number: number, on: boolean, range?: boolean) => void;
  pending: boolean;
  startTransition: (run: () => Promise<void>) => void;
} | null>(null);

const useSelection = () => {
  const selection = use(Selection);
  if (!selection) {
    throw new Error("useSelection is for inside InboxSelection");
  }
  return selection;
};

type Picks = { place: string; chosen: number[] };

const Kept = createContext<{
  picks: Picks;
  setPicks: (update: (picks: Picks) => Picks) => void;
  /** The last box ticked or unticked, and in which view: Shift+click's other end. */
  anchorRef: { current: { place: string; number: number } | null };
  pending: boolean;
  startTransition: (run: () => Promise<void>) => void;
} | null>(null);

/**
 * The Inbox's picks, held by its layout: the list and a conversation's page are two pages, and the picks (and an action
 * still running on them) carry from one to the other. Leaving the Inbox lets them go.
 */
export function InboxPicks({ children }: { children: ReactNode }) {
  const [picks, setPicks] = useState<Picks>({ place: "", chosen: [] });
  const anchorRef = useRef<{ place: string; number: number } | null>(null);
  const [pending, startTransition] = useTransition();
  return <Kept value={{ picks, setPicks, anchorRef, pending, startTransition }}>{children}</Kept>;
}

/**
 * The Inbox list's conversations picked for what's done to many at once (InboxBulk), as the list has them now (`listed`),
 * kept by InboxPicks for its view or search (`place`): another starts with none, and opening a conversation keeps them.
 * One that leaves the list (closed, answered) is let go, so it isn't picked again if it comes back.
 */
export function InboxSelection({ place, listed, children }: { place: string; listed: PickedConversation[]; children: ReactNode }) {
  const kept = use(Kept);
  if (!kept) {
    throw new Error("InboxSelection is for inside InboxPicks");
  }
  const { picks, setPicks, anchorRef } = kept;
  const [pending, startTransition] = useTransition();
  const chosen = picks.place === place ? picks.chosen : [];
  const setChosen = (update: (now: number[]) => number[]) => setPicks((now) => ({ place, chosen: update(now.place === place ? now.chosen : []) }));
  // Another view's picks are let go (coming back to it starts with none), with Shift+click's other end; and those no
  // longer in the list.
  const numbers = listed.map((c) => c.number).join(" ");
  useEffect(() => {
    const listedNow = numbers.split(" ").map(Number);
    if (anchorRef.current && anchorRef.current.place !== place) anchorRef.current = null;
    setPicks((now) =>
      now.place !== place ? { place, chosen: [] } : now.chosen.some((n) => !listedNow.includes(n)) ? { place, chosen: now.chosen.filter((n) => listedNow.includes(n)) } : now,
    );
  }, [place, numbers, setPicks, anchorRef]);
  const picked = listed.filter((c) => chosen.includes(c.number));
  const toggle = (number: number, on: boolean, range = false) => {
    const order = listed.map((c) => c.number);
    const end = range && anchorRef.current?.place === place ? anchorRef.current.number : number;
    const [from, to] = [order.indexOf(end), order.indexOf(number)];
    const span = from < 0 || to < 0 ? [number] : order.slice(Math.min(from, to), Math.max(from, to) + 1);
    anchorRef.current = { place, number };
    setChosen((now) => [...now.filter((n) => !span.includes(n)), ...(on ? span : [])]);
  };
  // Clearing (Clear, an action done) only this view's: an action that ends after they've moved to another view leaves that one's.
  const pick = (numbers: number[]) => setPicks((now) => (numbers.length === 0 && now.place !== place ? now : { place, chosen: numbers }));
  return <Selection value={{ listed, picked, pick, toggle, pending, startTransition }}>{children}</Selection>;
}

/**
 * A row's avatar (`children`), which turns into its checkbox on the row's hover or focus, and while it's picked. Where
 * there's no hover (phones, tablets), a tap on the avatar picks it, and once one is picked every row shows its box.
 */
export function PickConversation({ number, label, children }: { number: number; label: string; children: ReactNode }) {
  const { picked, toggle, pending } = useSelection();
  // Shift held as the pointer pressed (a click on the label reaches the box as another click, without it); the keyboard's
  // Space ticks one.
  const shift = useRef(false);
  const on = picked.some((c) => c.number === number);
  const any = picked.length > 0;
  return (
    // Over the row's link, which covers the row.
    <span
      className="group/pick relative z-10 mt-0.5 size-7.5 shrink-0"
      onMouseDown={(event) => {
        shift.current = event.shiftKey;
        // Not the text between the two clicks selected as well.
        if (event.shiftKey) event.preventDefault();
      }}
      onKeyDown={() => (shift.current = false)}
    >
      <span className={cn("block transition-opacity [@media(hover:hover)]:group-hover/row:opacity-0 group-has-[:focus-visible]/pick:opacity-0", on && "opacity-0", any && "[@media(hover:none)]:opacity-0")}>{children}</span>
      <label className="absolute inset-0 grid cursor-pointer place-items-center">
        <input
          type="checkbox"
          data-pick
          // Not `disabled`: that would drop the keyboard's focus while an action runs.
          aria-disabled={pending || undefined}
          aria-label={`Select ${label}`}
          checked={on}
          onChange={(event) => {
            if (!pending) toggle(number, event.currentTarget.checked, shift.current);
            shift.current = false;
          }}
          className={cn("size-4 accent-primary opacity-0 transition-opacity [@media(hover:hover)]:group-hover/row:opacity-100 focus-visible:opacity-100", on && "opacity-100", any && "[@media(hover:none)]:opacity-100")}
        />
      </label>
    </span>
  );
}

const count = (n: number) => (n === 1 ? "1 conversation" : `${n} conversations`);

/**
 * What can be done to the picked conversations, once some are, in a bar over the list header's first row (`children`,
 * its title and options), so the list doesn't move: how many, all of them, Clear; then Close (Reopen when they're all
 * closed), Priority (Remove priority when they all are), Assign, Snooze (not for closed ones, nor spam) and Spam (Not
 * spam in Spam). Each conversation is saved as on its own; what fails is said and the rest still go.
 */
export function InboxBulk({ projectSlug, open, spam, team, children }: { projectSlug: string; open: number | null; spam: boolean; team: (Teammate & { you: boolean })[]; children: ReactNode }) {
  const { listed, picked, pick, pending, startTransition } = useSelection();
  const router = useRouter();
  const client = useTRPCClient();
  const headerRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  useFadingRow(actionsRef, picked.length);
  useToastsBelow(headerRef, picked.length > 0);
  // The bar gone (an action done, Clear) with the focus, which went with its button: to the Inbox's options, in the
  // header it covered. Not when the focus is somewhere (a row's box, unticked last).
  const hadBar = useRef(false);
  // Not spam asking first, where it unblocks addresses (they're rules the team made). A view change can clear the
  // picks while it's open: closed then, so another selection doesn't show it again.
  const [unblocking, setUnblocking] = useState(false);
  if (picked.length === 0 && unblocking) {
    setUnblocking(false);
  }
  useEffect(() => {
    if (hadBar.current && picked.length === 0 && document.activeElement === document.body) {
      // Once it's visible: its transitions take `visibility` with them, so it can't take focus until they're done.
      const button = headerRef.current?.querySelector<HTMLElement>("header button[aria-haspopup]");
      void Promise.allSettled(button?.getAnimations().map((animation) => animation.finished) ?? []).then(() => {
        if (document.activeElement === document.body) button?.focus({ preventScroll: true });
      });
    }
    hadBar.current = picked.length > 0;
  }, [picked.length]);

  const toolbar = (bar?: ReactNode) => (
    <div ref={headerRef} className={cn("grid min-w-0 shrink-0 grid-cols-1", STICKY_PANE_HEADER, bar && "[&>div>header>div:first-child]:invisible")}>
      <div className="contents [&>*]:min-w-0 [&>*]:[grid-area:1/1]">{children}</div>
      {bar}
    </div>
  );
  if (picked.length === 0) {
    return toolbar();
  }

  // Each in turn, then the list again with none picked. The open one, when it's among them and the change takes it out
  // of the view (`leaves`), makes way for the next, as its own Close does. What Not spam left in place or undid (a
  // blocked sender, an address taken off the block list) is said under the toast, as on one conversation.
  const run = (rows: PickedConversation[], change: Change, done: string, leaves = false) =>
    startTransition(async () => {
      const moved = open !== null && rows.some((c) => c.number === open) ? actOn(open, leaves) : () => {};
      // Moved on from only once its own change is saved: one that failed stays open, unchanged.
      let openSaved = false;
      const notices = new Set<string>();
      const failed = await eachPost(rows, (c) =>
        client.conversations.update.mutate({ project: projectSlug, number: c.number, ...change }).then(
          (saved) => {
            if (c.number === open) openSaved = true;
            if ("notice" in saved && saved.notice) notices.add(saved.notice);
            return {};
          },
          (error: unknown) => ({ error: errorMessage(error) }),
        ),
      );
      const description = notices.size > 0 ? [...notices].join(" ") : undefined;
      if (failed.length === 0) {
        toast.success(done, { description });
      } else {
        toast.error(`${rows.length - failed.length} of ${rows.length} done. ${failed.join(" ")}`, { description });
      }
      pick([]);
      refreshAfterAction(router);
      if (openSaved) moved();
    });

  const n = picked.length;
  const allClosed = picked.every((c) => c.closed);
  const allPriority = picked.every((c) => c.priority);
  const snoozable = picked.filter((c) => !c.closed);
  const self = team.find((m) => m.you);
  const all = picked.length === listed.length;
  // One address once, however many of its conversations are picked.
  const unblocks = [...new Set(picked.flatMap((c) => (c.unblocks ? [c.unblocks] : [])))];
  const notSpam = () => run(picked, { spam: false }, `${count(n)} moved back to the inbox`, true);
  const snooze = (until: Date) => run(snoozable, { snoozedUntil: until.toISOString() }, `${count(snoozable.length)} snoozed till ${snoozeTime(until)}`, true);
  // The mock's, a little tighter so all five fit the list's narrowest width (no carets): small, with the open menu's button filled (over the outline's own open and hover looks).
  const button = "h-6.5 gap-0.75 px-1.25 text-[0.71875rem] aria-expanded:border-primary! aria-expanded:bg-primary! aria-expanded:text-primary-foreground!";

  return toolbar(
    <div
      role="toolbar"
      aria-label="Selected conversations"
      className="relative z-20 flex h-15 min-w-0 flex-col justify-center gap-1.5 self-start rounded-t-2xl border-b border-primary/35 bg-primary/6 px-3 py-1 text-xs [grid-area:1/1]"
    >
      <div className="flex h-5 items-center gap-2">
        <input
          type="checkbox"
          aria-label="Select all"
          aria-disabled={pending || undefined}
          checked={all}
          ref={(box) => {
            if (box) box.indeterminate = !all;
          }}
          onChange={() => {
            if (!pending) pick(all ? [] : listed.map((c) => c.number));
          }}
          className="size-4 accent-primary"
        />
        <span className="font-medium tabular-nums">{n} selected</span>
        <Button variant="ghost" size="xs" disabled={pending} focusableWhenDisabled onClick={() => pick([])} className="ml-auto h-5 px-1.5 font-normal text-muted-foreground">
          <XIcon />
          Clear
        </Button>
      </div>
      <div ref={actionsRef} className={cn("-m-1 flex min-w-0 items-center gap-0.75 overflow-x-auto p-1 [scrollbar-width:none] *:scroll-mx-12", FADE_AT_MORE)}>
        {allClosed ? (
          <Button variant="outline" size="xs" className={button} disabled={pending} focusableWhenDisabled onClick={() => run(picked, { status: "open" }, `${count(n)} reopened`)}>
            <RotateCcwIcon />
            Reopen
          </Button>
        ) : (
          <Button
            variant="outline"
            size="xs"
            className={button}
            disabled={pending}
            focusableWhenDisabled
            onClick={() => {
              const closing = picked.filter((c) => !c.closed);
              run(closing, { status: "closed" }, `${count(closing.length)} closed`, true);
            }}
          >
            <CheckIcon />
            Close
          </Button>
        )}
        <Button
          variant="outline"
          size="xs"
          className={button}
          disabled={pending}
          focusableWhenDisabled
          onClick={() => run(picked, { priority: !allPriority }, allPriority ? `Priority removed from ${count(n)}` : `${count(n)} marked priority`)}
        >
          {allPriority ? <FlagOffIcon /> : <FlagIcon />}
          {allPriority ? "Remove priority" : "Priority"}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="outline" size="xs" className={button} disabled={pending} focusableWhenDisabled />}>
            <UserIcon />
            Assign
          </DropdownMenuTrigger>
          {/* As wide as the longest name, but never wider than the screen: a long one wraps. */}
          <DropdownMenuContent align="start" className="w-max min-w-48 max-w-[calc(100vw-2rem)]">
            {self && (
              <DropdownMenuItem onClick={() => run(picked, { assignee: self.email }, `${count(n)} assigned to you`)}>
                <TeammateAvatar teammate={self} />
                Assign to me
              </DropdownMenuItem>
            )}
            {self && team.length > 1 && <DropdownMenuSeparator />}
            {team
              .filter((m) => !m.you)
              .map((m) => (
                <DropdownMenuItem key={m.email} onClick={() => run(picked, { assignee: m.email }, `${count(n)} assigned to ${m.name}`)}>
                  <TeammateAvatar teammate={m} />
                  <span className="min-w-0 break-words">{m.name}</span>
                </DropdownMenuItem>
              ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => run(picked, { assignee: null }, `${count(n)} unassigned`)}>Unassign</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {/* Closed ones and spam aren't snoozed (conversations.update refuses them). */}
        {!spam && snoozable.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" size="xs" className={button} disabled={pending} focusableWhenDisabled />}>
              <AlarmClockIcon />
              Snooze
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-auto min-w-40">
              <DropdownMenuItem onClick={() => snooze(new Date(Date.now() + 3 * 3_600_000))}>In 3 hours</DropdownMenuItem>
              <DropdownMenuItem onClick={() => snooze(morning(1))}>Tomorrow, 9:00</DropdownMenuItem>
              {/* Next Monday, or a week on when it's Monday. */}
              <DropdownMenuItem onClick={() => snooze(morning((8 - new Date().getDay()) % 7 || 7))}>Monday, 9:00</DropdownMenuItem>
              {snoozable.some((c) => c.snoozed) && (
                <DropdownMenuItem onClick={() => run(snoozable.filter((c) => c.snoozed), { snoozedUntil: null }, "Back in the inbox")}>Wake now</DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {spam ? (
          <Button variant="outline" size="xs" className={button} disabled={pending} focusableWhenDisabled onClick={() => (unblocks.length > 0 ? setUnblocking(true) : notSpam())}>
            <InboxIcon />
            Not spam
          </Button>
        ) : (
          <Button variant="outline" size="xs" className={button} disabled={pending} focusableWhenDisabled onClick={() => run(picked, { spam: true }, `${count(n)} marked as spam`, true)}>
            <CircleAlertIcon />
            Spam
          </Button>
        )}
      </div>

      <AlertDialog open={unblocking} onOpenChange={setUnblocking}>
        <AlertDialogContent closeDisabled={pending}>
          <AlertDialogHeader>
            <AlertDialogTitle>Move {count(n)} out of spam?</AlertDialogTitle>
            <AlertDialogDescription className="wrap-anywhere">This unblocks {unblocks.join(", ")}.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={() => {
                setUnblocking(false);
                notSpam();
              }}
            >
              Not spam, and unblock
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>,
  );
}
