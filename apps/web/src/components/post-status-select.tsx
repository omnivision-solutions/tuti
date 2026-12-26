"use client";

import type { PostStatus } from "@tuti/db";
import { cn } from "cn";
import { ChevronDownIcon, EllipsisIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ComponentProps, createContext, type ReactNode, type TransitionStartFunction, use, useEffect, useOptimistic, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { PostStatusBadge, STATUS_LABELS, StatusDot } from "@/components/post-status-badge";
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { errorMessage, useInOrder, useTRPCClient } from "@/components/trpc";
import { mayEmail, statusPrompt } from "@/lib/status-prompt";

const STATUSES = Object.keys(STATUS_LABELS) as PostStatus[];

/** How many people moving a post to each status emails. */
type Counts = Partial<Record<PostStatus, number>>;

/** posts.moveEmails' answer, by the post's number: the counts, and the status they were counted from. */
export type MoveEmails = Map<number, { status: PostStatus; emails: Counts }>;

const Saving = createContext<{ saving: number[]; hold: (numbers: number[]) => void }>({ saving: [], hold: () => {} });

/**
 * Around a page with more than one way to set a post's status (its row's menu, Status in the pane, Set status on the
 * picked rows): while one saves, the others are off for its posts. Whether to ask first is judged by the status the post
 * has, and a move sent behind another would go out by the one before, emailing people nobody was asked about.
 */
export function StatusSaves({ children }: { children: ReactNode }) {
  const [saving, add] = useOptimistic<number[]>([]);
  return <Saving value={{ saving, hold: (numbers) => add((now) => [...now, ...numbers]) }}>{children}</Saving>;
}

/** `hold`: posts (their numbers) being saved, called in the save's transition, till it's done; `held`: whether one is. */
export function useStatusSaves() {
  const { saving, hold } = use(Saving);
  return { held: (number: number) => saving.includes(number), hold };
}

/** A post that may be moved, with its status as the page shows it. */
type Moving = { number: number; status: PostStatus };

/**
 * How many each move of some posts emails, for the question before it. `read` asks for it as a menu opens or a drag
 * starts, so it's usually there by the time a status is chosen; `get` is what came, or a promise while it's on its way.
 * Never one read for a status the page no longer shows (a refresh behind an open menu), and asked for once more when it
 * failed: rejected only when that fails too, for the move not to go unasked.
 */
export function useMoveEmails(projectSlug: string) {
  const client = useTRPCClient();
  const last = useRef<{ reading: Promise<MoveEmails>; came?: MoveEmails } | null>(null);
  const read = (posts: Moving[]) => {
    const now: NonNullable<typeof last.current> = {
      reading: client.posts.moveEmails
        .query({ project: projectSlug, numbers: posts.map((post) => post.number) })
        .then((answer) => (now.came = new Map(answer.posts.map((post) => [post.number, post])))),
    };
    // Failing is `get`'s to say, once a status is chosen.
    now.reading.catch(() => {});
    last.current = now;
    return now.reading;
  };
  const get = (posts: Moving[]): MoveEmails | Promise<MoveEmails> => {
    const current = (came: MoveEmails) => posts.every((post) => came.get(post.number)?.status === post.status);
    const now = last.current;
    if (now?.came && current(now.came)) {
      return now.came;
    }
    return now ? now.reading.then((came) => (current(came) ? came : read(posts)), () => read(posts)) : read(posts);
  };
  return { read, get };
}

/**
 * A status menu over `posts`: how many each move emails is read as it opens, and a status chosen goes to `decide` with
 * it. Chosen before it's there, the menu stays open, its statuses disabled (`held`), till it is; closing the menu lets
 * the choice go, and so does its leaving the page (Back, its row or the picks gone). When it can't be read the menu closes, saying so, and nothing is moved.
 */
export function useStatusMenu(projectSlug: string, posts: Moving[], decide: (status: PostStatus, emails: MoveEmails) => void) {
  const { read, get } = useMoveEmails(projectSlug);
  const [open, setOpen] = useState(false);
  // The choice waiting for the count: its own object, so one let go isn't taken for the next.
  const [held, setHeld] = useState(false);
  const holding = useRef<object | null>(null);
  useEffect(() => () => void (holding.current = null), []);
  const show = (next: boolean) => {
    holding.current = null;
    setHeld(false);
    setOpen(next);
  };
  const pick = (status: PostStatus) => {
    const emails = mayEmail(status) ? get(posts) : new Map();
    if (emails instanceof Map) {
      return decide(status, emails);
    }
    const choice = (holding.current = {});
    setHeld(true);
    emails.then(
      (came) => {
        if (holding.current === choice) {
          show(false);
          decide(status, came);
        }
      },
      (error: unknown) => {
        if (holding.current === choice) {
          show(false);
          toast.error(errorMessage(error));
        }
      },
    );
  };
  const onOpenChange: ComponentProps<typeof DropdownMenu>["onOpenChange"] = (next, details) => {
    // The item just clicked would close it: not while its choice waits.
    if (!next && holding.current && details.reason === "item-press") {
      return details.cancel();
    }
    if (next) {
      read(posts);
    }
    show(next);
  };
  return { menu: { open, onOpenChange }, held, pick };
}

/**
 * Saves a post's status: posts.update, the one operation the roadmap, Feedback's list and a post's page change it with,
 * in the page's order (useInOrder: tRPC calls don't wait for each other, as server actions did), then the page again
 * (in the caller's `startTransition`).
 * Nothing, or what it was refused with.
 */
export function useSavePostStatus(projectSlug: string, startTransition: TransitionStartFunction) {
  const client = useTRPCClient();
  const inOrder = useInOrder();
  const router = useRouter();
  return (number: number, status: PostStatus): Promise<{ error?: string }> =>
    inOrder(() => client.posts.update.mutate({ project: projectSlug, number, status: status.toLowerCase() as Lowercase<PostStatus> })).then(
      () => {
        // In the caller's transition: its control stays pending till the page shows the new status, as with the action.
        startTransition(() => router.refresh());
        return {};
      },
      (error: unknown) => ({ error: errorMessage(error) }),
    );
}

/**
 * A post's status change: `change` saves it; `ask` asks first with statusPrompt's words, in `dialog`, till it's
 * confirmed or cancelled.
 */
function useStatusChange(projectSlug: string, number: number, title: string, { onSave, onChanged }: { onSave?: () => void; onChanged?: (status: PostStatus) => void } = {}) {
  const [pending, startTransition] = useTransition();
  const { held, hold } = useStatusSaves();
  const [asking, setAsking] = useState<{ status: PostStatus; prompt: string } | null>(null);
  const save = useSavePostStatus(projectSlug, startTransition);
  const change = (value: PostStatus) =>
    startTransition(async () => {
      hold([number]);
      onSave?.();
      const result = await save(number, value);
      setAsking(null);
      if (result.error) {
        toast.error(result.error);
      } else {
        toast.success(`Status: ${STATUS_LABELS[value]}`);
        onChanged?.(value);
      }
    });
  // Kept while the dialog closes, so its words don't change as it fades.
  const [shown, setShown] = useState(asking);
  if (asking && asking !== shown) {
    setShown(asking);
  }
  const label = shown && STATUS_LABELS[shown.status].toLowerCase();
  const dialog = (
    <AlertDialog open={asking !== null} onOpenChange={(open) => !open && !pending && setAsking(null)}>
      <AlertDialogContent closeDisabled={pending}>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">
            Mark “{title}” {label}?
          </AlertDialogTitle>
          <AlertDialogDescription>{shown?.prompt}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={pending} focusableWhenDisabled onClick={() => shown && change(shown.status)}>
            Mark {label}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { pending: pending || held(number), change, ask: (value: PostStatus, prompt: string) => setAsking({ status: value, prompt }), dialog };
}

/** Team-only: shows a post's status and changes it. A move that emails people asks first, saying how many (`emails`, read with its page). */
export function PostStatusSelect({
  projectSlug,
  number,
  title,
  status,
  emails,
  className,
}: {
  projectSlug: string;
  /** The post's number. */
  number: number;
  title: string;
  status: PostStatus;
  emails: Counts;
  className?: string;
}) {
  const { pending, change, ask, dialog } = useStatusChange(projectSlug, number, title);

  return (
    <>
      {dialog}
      <Select
        items={STATUS_LABELS}
        value={status}
        disabled={pending}
        onValueChange={(value) => {
          const prompt = statusPrompt(status, value as PostStatus, emails);
          if (prompt) ask(value as PostStatus, prompt);
          else change(value as PostStatus);
        }}
      >
        <SelectTrigger size="sm" className={cn("w-36", className)} aria-label="Status">
          {/* Its colour dot before it, as in the menus and the status pill. */}
          <SelectValue>
            {(value: PostStatus) => (
              <>
                <StatusDot status={value} />
                {STATUS_LABELS[value]}
              </>
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {STATUSES.map((s) => (
            <SelectItem key={s} value={s}>
              <StatusDot status={s} />
              {STATUS_LABELS[s]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </>
  );
}

/**
 * Team-only, for lists: the status as its badge, which opens a menu to change it. A move that emails people asks first
 * (how many is read as the menu opens: useStatusMenu), here or through `onAsk` for the list to ask; `onSave` hears each
 * change as it's sent (in its transition), `onChanged` once it's saved. Off while `busy`: the post is being moved elsewhere.
 * With `badge={false}`, where the list already says the status (a roadmap column), a small button opens the menu instead.
 */
export function PostStatusMenu({
  projectSlug,
  number,
  title,
  status,
  onAsk,
  onSave,
  onChanged,
  badge = true,
  busy = false,
}: {
  projectSlug: string;
  /** The post's number. */
  number: number;
  title: string;
  status: PostStatus;
  /** Asks in place of this, with the question's words (statusPrompt). */
  onAsk?: (status: PostStatus, prompt: string) => void;
  onSave?: () => void;
  onChanged?: (status: PostStatus) => void;
  badge?: boolean;
  busy?: boolean;
}) {
  const { pending: saving, change, ask, dialog } = useStatusChange(projectSlug, number, title, { onSave, onChanged });
  const pending = saving || busy;
  const { menu, held, pick } = useStatusMenu(projectSlug, [{ number, status }], (value, emails) => {
    // From the status it has now, whatever the page still shows.
    const post = emails.get(number);
    const prompt = post && statusPrompt(post.status, value, post.emails);
    if (prompt) (onAsk ?? ask)(value, prompt);
    else change(value);
  });

  return (
    <>
      {!onAsk && dialog}
      <DropdownMenu {...menu}>
        {badge ? (
          <DropdownMenuTrigger
            disabled={pending}
            aria-label={`Status: ${STATUS_LABELS[status]}`}
            className="group/status shrink-0 cursor-pointer rounded-4xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-default disabled:opacity-50"
          >
            {/* The chevron says it's a menu. */}
            <span className="inline-flex items-center gap-0.5">
              <PostStatusBadge status={status} />
              <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
            </span>
          </DropdownMenuTrigger>
        ) : (
          <DropdownMenuTrigger
            render={<Button variant="ghost" size="icon-xs" disabled={pending} focusableWhenDisabled aria-label={`Status: ${STATUS_LABELS[status]}`} title="Change status" className="text-muted-foreground" />}
          >
            <EllipsisIcon />
          </DropdownMenuTrigger>
        )}
        <DropdownMenuContent align="end" className="w-auto min-w-40">
          <DropdownMenuRadioGroup
            value={status}
            disabled={held}
            onValueChange={(value) => pick(value as PostStatus)}
          >
            {STATUSES.map((s) => (
              <DropdownMenuRadioItem key={s} value={s} closeOnClick>
                <StatusDot status={s} />
                {STATUS_LABELS[s]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
