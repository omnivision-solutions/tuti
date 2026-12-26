"use client";

import type { PostStatus, PostVisibility } from "@tuti/db";
import { CalendarIcon, ChevronUpIcon } from "lucide-react";
import Link from "@/components/link";
import { useRouter } from "next/navigation";
import { useEffect, useOptimistic, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { STATUS_LABELS, StatusIcon } from "@/components/post-status-badge";
import { type MoveEmails, PostStatusMenu, useMoveEmails, useSavePostStatus } from "@/components/post-status-select";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { VisibilityBadge } from "@/components/visibility-badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
import { errorMessage } from "@/components/trpc";
import { initial } from "@/lib/format";
import { statusPrompt } from "@/lib/status-prompt";
import { cn } from "@/lib/utils";

type Card = {
  id: string;
  number: number;
  title: string;
  status: PostStatus;
  votes: number;
  board: string;
  /** Who sees it besides the team (a badge when it isn't everyone). */
  visibility: PostVisibility;
  asking: string | null;
  eta: string | null;
  owner: { name: string; image: string | null } | null;
  /** The start of what was asked, under the title. */
  excerpt: string | null;
};

type Column = { status: PostStatus; posts: Card[] };

/**
 * A card with a move of its own under way: to `to`'s column, or (null) still where it was. `saved`: only the page is
 * awaited. `counting`: dropped, and who that emails is still on its way.
 */
type Move = { card: Card; to: PostStatus | null; saved?: boolean; counting?: boolean };

/** The columns with `card` in `to`'s, where the page then has it: Completed's latest first, the others' most voted for, then newest. */
const withMove = (columns: Column[], move: Move) => {
  const { to } = move;
  // As the page has it now (a teammate may have changed it since the move, or taken it off the board).
  const card = columns.flatMap(({ posts }) => posts).find((post) => post.id === move.card.id);
  if (!to || !card) return columns;
  return columns.map(({ status, posts }) => {
    const others = posts.filter((post) => post.id !== card.id);
    if (status !== to) return { status, posts: others };
    const next = to === "COMPLETED" ? 0 : others.findIndex((post) => post.votes < card.votes || (post.votes === card.votes && post.number < card.number));
    return { status, posts: others.toSpliced(next < 0 ? others.length : next, 0, { ...card, status: to }) };
  });
};

/** A move asked about first: its card, the status it goes to and what the question says (statusPrompt). */
type Asked = { card: Card; status: PostStatus; prompt: string };

/**
 * The team's roadmap: a column per status, each card dragged to another to change its status (or
 * moved with its status menu, from the keyboard). A move that emails the people who asked asks first, as a post's
 * status menu does (statusPrompt). A card moved
 * from its status menu takes the focus in its new column, on its status button, so the keyboard carries on from it.
 */
export function RoadmapBoard({ projectSlug, columns: saved, completedDays }: { projectSlug: string; columns: Column[]; completedDays: number }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const save = useSavePostStatus(projectSlug, startTransition);
  // The moves under way, each shown at once, till the page as saved is in. One refused is taken out: its card is back
  // where it was, whatever else is still being saved.
  const [moves, showMoves] = useOptimistic<Move[]>([]);
  const columns = moves.reduce(withMove, saved);
  // Not moved again till it's saved: who the next move emails is read from the status saved, and it would go out unasked.
  // Nor is any card while one's count is on its way: its question would take the place of theirs.
  const busy = (card: Card) => moves.some((move) => move.counting || (move.card.id === card.id && !move.saved));
  // The card being dragged; it and the column it's over are marked on their elements: a column crossed doesn't draw
  // every card again.
  const dragging = useRef<Card | null>(null);
  const over = useRef<Element | null>(null);
  const mark = (column: Element | null) => {
    if (over.current !== column) over.current?.removeAttribute("data-over");
    column?.setAttribute("data-over", "");
    over.current = column;
  };
  // The move asked about.
  const [asking, setAsking] = useState<Asked | null>(null);
  // Confirmed, its question stays open till it's saved. Another card's stays: it can be asked about meanwhile.
  const confirming = asking !== null && busy(asking.card);
  // The last move asked about, kept while its question fades out.
  const [question, setQuestion] = useState<Asked | null>(null);
  // Asks before moving `card` to `status`, which emails its people (statusPrompt's words, as a post's menu asks).
  const ask = (card: Card, status: PostStatus, prompt: string) => {
    setAsking({ card, status, prompt });
    setQuestion({ card, status, prompt });
  };
  // Who the card being dragged emails, read as the drag starts.
  const moveEmails = useMoveEmails(projectSlug);
  // The column a phone shows (the others are beside it from tablet width up).
  const [shown, setShown] = useState<PostStatus>(columns[0]?.status ?? "PLANNED");
  // A card moved, and the pointer presses so far as it was moved if the move began with a key on one of its controls
  // (its status menu, or its question; -1 for a drag or a pointer's pick or confirm: the focus stays).
  // `status`: the column it's awaited in; none after a refusal, whichever it's back in.
  const [moved, setMoved] = useState<{ id: string; status?: PostStatus; presses: number } | null>(null);
  const focused = useRef<typeof moved>(null);
  const board = useRef<HTMLDivElement>(null);
  // Pointer presses anywhere (a click, a tap, a drag's start): one since a move started means the person went elsewhere.
  const presses = useRef(0);
  useEffect(() => {
    const press = () => presses.current++;
    document.addEventListener("pointerdown", press, true);
    return () => document.removeEventListener("pointerdown", press, true);
  }, []);
  // When each card's status was picked from its menu with a key (a key on one of its items, through the portal; a
  // press on one forgets it: a pointer's pick).
  const pickedAt = useRef(new Map<string, number>());
  const picked = (id: string, key: boolean) => (event: { target: EventTarget }) => {
    if (event.target instanceof Element && event.target.closest('[role^="menuitem"]')) {
      if (key) {
        pickedAt.current.set(id, presses.current);
      } else {
        pickedAt.current.delete(id);
      }
    }
  };

  // Once the card is in its new column (the refreshed columns can come after the change is saved), the focus follows it
  // if the move began with a key on its control and the focus is still there: gone with it (to the page), or in its
  // closing question. Anywhere else (pressed elsewhere, tabbed on, another card's question open), it stays.
  useEffect(() => {
    if (moved && moved !== focused.current && saved.some(({ status, posts }) => (!moved.status || status === moved.status) && posts.some((post) => post.id === moved.id))) {
      focused.current = moved;
      const at = document.activeElement;
      if (moved.presses === presses.current && asking === null && (!at || at === document.body || at.closest('[role="alertdialog"]'))) {
        board.current?.querySelector<HTMLElement>(`[data-card="${moved.id}"] [aria-label^="Status:"]`)?.focus();
      }
    }
  }, [moved, saved, asking]);

  // `byKey`: confirmed with a key in the question. A drag, or a click on its Mark button, leaves the focus alone.
  const move = (card: Card, status: PostStatus, asked: Asked | null = null, byKey = false) => {
    const from = byKey ? presses.current : -1;
    startTransition(async () => {
      const shown = { card, to: status };
      showMoves((now) => [...now, shown]);
      const result = await save(card.number, status);
      setAsking((now) => (now === asked ? null : now));
      if (result.error) {
        toast.error(result.error);
        // The card back where it is (saved, it's refreshed already), in this move's transition (after an await, React's
        // own updates aren't, unless started again), and the focus with it.
        startTransition(() => {
          showMoves((now) => now.filter((each) => each !== shown));
          setMoved({ id: card.id, presses: from });
          router.refresh();
        });
      } else {
        startTransition(() => showMoves((now) => now.map((each) => (each === shown ? { ...each, saved: true } : each))));
        toast.success(`${card.title}: ${STATUS_LABELS[status]}`);
        setMoved({ id: card.id, status, presses: from });
        // On a phone the column it went to is the one shown, so it (and the focus) can follow it.
        if (columns.some((column) => column.status === status)) setShown(status);
      }
    });
  };

  // The status asked about, as the question says it: "completed", "in progress".
  const label = STATUS_LABELS[question?.status ?? "COMPLETED"].toLowerCase();

  // Whether the board is still on the page.
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  const drop = (status: PostStatus) => {
    const card = dragging.current;
    dragging.current = null;
    mark(null);
    if (!card || card.status === status) {
      return;
    }
    const decide = (emails: MoveEmails) => {
      const post = emails.get(card.number);
      const prompt = post && statusPrompt(post.status, status, post.emails);
      if (prompt) ask(card, status, prompt);
      else move(card, status);
    };
    const emails = moveEmails.get([card]);
    if (emails instanceof Map) {
      return decide(emails);
    }
    // Dropped before it's there: nothing on the board is moved till it is. When it can't be read, the card stays where
    // it was; nor is it moved once the board has gone (Back).
    startTransition(async () => {
      const wait: Move = { card, to: null, counting: true };
      showMoves((now) => [...now, wait]);
      const came = await emails.catch((error: unknown) => {
        if (here.current) toast.error(errorMessage(error));
        return null;
      });
      startTransition(() => showMoves((now) => now.filter((each) => each !== wait)));
      if (came && here.current) decide(came);
    });
  };

  return (
    <>
      {/* On phones, which column shows: the statuses as a segmented row, each with its count. */}
      <Tabs value={shown} onValueChange={(value) => setShown(value as PostStatus)} className="md:hidden">
        <TabsList aria-label="Column" className="w-full">
          {columns.map(({ status, posts }) => (
            <TabsTrigger key={status} value={status} className="flex flex-1 items-center justify-center gap-1 px-1.5 text-xs">
              {STATUS_LABELS[status]} <span className="text-muted-foreground tabular-nums">{posts.length}</span>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <div ref={board} className="grid gap-4 md:grid-cols-3 md:items-start" data-pending={pending || undefined}>
        {columns.map(({ status, posts }) => (
          <section
            key={status}
            aria-label={STATUS_LABELS[status]}
            onDragOver={(event) => {
              if (dragging.current) {
                event.preventDefault();
                mark(event.currentTarget);
              }
            }}
            onDragLeave={() => mark(null)}
            onDrop={(event) => {
              event.preventDefault();
              drop(status);
            }}
            className={cn(
              // No fill: the cards make the lanes (Featurebase's way); the header's icon says the status.
              "flex min-h-40 flex-col gap-3 rounded-xl p-1 transition-colors data-over:bg-primary/10 data-over:ring-2 data-over:ring-primary/40",
              // On phones one column at a time, picked above them.
              status !== shown && "max-md:hidden",
            )}
          >
            {/* One line, so every column's cards start level (Completed's note drops under its name only where it doesn't
                fit). On phones only Completed's note: the switcher above says which column it is. */}
            <div className={cn("flex flex-wrap items-center gap-x-2 px-1 pt-0.5", status !== "COMPLETED" && "max-md:hidden")}>
              <h2 className="flex items-center gap-2 text-[1rem] font-semibold whitespace-nowrap max-md:hidden">
                <StatusIcon status={status} />
                {STATUS_LABELS[status]}
                <span className="rounded-full bg-card px-2 text-xs font-medium text-muted-foreground tabular-nums ring-1 ring-border">{posts.length}</span>
              </h2>
              {status === "COMPLETED" && <p className="text-xs whitespace-nowrap text-muted-foreground">Last {completedDays} days</p>}
            </div>
            {posts.length === 0 && <p className="rounded-lg border border-dashed py-6 text-center text-sm text-muted-foreground">Drag a post here.</p>}
            <ul className="flex flex-col gap-2">
              {posts.map((card) => (
                <li
                  key={card.id}
                  data-card={card.id}
                  onKeyDownCapture={picked(card.id, true)}
                  onPointerDownCapture={picked(card.id, false)}
                  draggable={!busy(card)}
                  onDragStart={(event) => {
                    // By its title too: a link can be dragged on its own.
                    if (busy(card)) return event.preventDefault();
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", card.id);
                    dragging.current = card;
                    event.currentTarget.setAttribute("data-dragged", "");
                    moveEmails.read([card]);
                  }}
                  onDragEnd={(event) => {
                    dragging.current = null;
                    event.currentTarget.removeAttribute("data-dragged");
                    mark(null);
                  }}
                  className="group/card flex cursor-grab flex-col gap-1.5 rounded-lg bg-card p-3 text-sm shadow-xs ring-1 ring-border transition-shadow hover:shadow-sm active:cursor-grabbing data-dragged:opacity-50"
                >
                  {/* The board on top, small, the votes at its right; the title and the start of the post; then who owns it,
                      when it's due and its status menu. */}
                  <div className="flex items-start gap-2">
                    <span className="min-w-0 flex-1 truncate pt-0.5 text-xs text-muted-foreground">{card.board}</span>
                    {card.visibility !== "PUBLIC" && <VisibilityBadge visibility={card.visibility} />}
                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-muted px-2 py-0.5 text-xs font-semibold tabular-nums">
                      <ChevronUpIcon aria-hidden className="size-3.5 text-muted-foreground" />
                      {card.votes}
                      <span className="sr-only">{card.votes === 1 ? " vote" : " votes"}</span>
                    </span>
                    {/* Shown on hover only where there's hover (a touch tablet at laptop width always shows it). */}
                    <span className="-my-1 [@media(hover:hover)]:lg:opacity-0 [@media(hover:hover)]:lg:group-focus-within/card:opacity-100 [@media(hover:hover)]:lg:group-hover/card:opacity-100">
                      <PostStatusMenu
                        projectSlug={projectSlug}
                        number={card.number}
                        title={card.title}
                        status={card.status}
                        // The column says the status.
                        badge={false}
                        busy={busy(card)}
                        onSave={() => showMoves((now) => [...now, { card, to: null }])}
                        // From the menu (the keyboard's and a phone's way) a move that emails asks first too.
                        onAsk={(status, prompt) => ask(card, status, prompt)}
                        onChanged={(status) => {
                          // A drag of it before, still laid over the page: to where it is now.
                          startTransition(() => showMoves((now) => now.map((each) => (each.to && each.card.id === card.id ? { ...each, to: status } : each))));
                          setMoved({ id: card.id, status, presses: pickedAt.current.get(card.id) ?? -1 });
                          // Off the roadmap (Open, Closed…): the column shown stays.
                          if (columns.some((column) => column.status === status)) setShown(status);
                        }}
                      />
                    </span>
                  </div>
                  <Link href={`/app/${projectSlug}/p/${card.number}`} className="text-[1rem] leading-snug font-semibold break-words hover:underline">
                    {card.title}
                  </Link>
                  {card.excerpt && <p className="line-clamp-2 text-sm text-muted-foreground">{card.excerpt}</p>}
                  {/* Who owns it and when it's due, when there's either. */}
                  {(card.owner || card.eta || card.asking) && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs text-muted-foreground">
                    {card.owner ? (
                      <span className="inline-flex min-w-0 items-center gap-1.5" title={card.owner.name}>
                        <Avatar size="sm" className="size-5" aria-hidden>
                          {card.owner.image && <AvatarImage src={card.owner.image} alt="" />}
                          <AvatarFallback className="text-[0.6875rem]">{initial(card.owner.name)}</AvatarFallback>
                        </Avatar>
                        <span className="truncate text-foreground" aria-hidden>
                          {card.owner.name.trim().split(/\s+/)[0]}
                        </span>
                        <span className="sr-only">Owner: {card.owner.name}</span>
                      </span>
                    ) : null}
                    {card.eta && (
                      <span className="inline-flex items-center gap-1 whitespace-nowrap">
                        <CalendarIcon aria-hidden className="size-3.5" />
                        <span className="sr-only">ETA </span>
                        {card.eta}
                      </span>
                    )}
                    {card.asking && <span className="min-w-0 truncate">{card.asking}</span>}
                  </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>

      <AlertDialog open={asking !== null} onOpenChange={(open) => !open && !confirming && setAsking(null)}>
        <AlertDialogContent closeDisabled={confirming}>
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">
              Mark “{question?.card.title}” {label}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {question?.prompt}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={confirming}>Cancel</AlertDialogCancel>
            {/* Enter or Space clicks it with `detail` 0: confirmed with a key. */}
            <AlertDialogAction disabled={confirming} focusableWhenDisabled onClick={(event) => asking && move(asking.card, asking.status, asking, event.detail === 0)}>
              Mark {label}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
