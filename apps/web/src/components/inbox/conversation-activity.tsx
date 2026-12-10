"use client";

import { cn } from "cn";
import { CircleCheckIcon, ClockIcon, HistoryIcon, MessageSquareIcon, ShieldCheckIcon, ShieldXIcon, SparklesIcon, UserIcon, UsersIcon, ZapIcon, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import type { Activity } from "@/server/operations/conversation-activity";
import { HANDOVER_REASONS } from "@/lib/workflows";
import { errorMessage, useTRPCClient } from "@/components/trpc";

import { DetailSection } from "./detail-section";

type Event = Activity["events"][number];

/** Each step's icon and its tint, by who did it: the person, the spam filter, a workflow, the AI, a teammate (or an API key), Tuti. */
const LOOKS: Record<Event["actor"], { icon: LucideIcon; tint: string }> = {
  user: { icon: MessageSquareIcon, tint: "bg-muted text-muted-foreground" },
  spam_filter: { icon: ShieldCheckIcon, tint: "bg-status-completed/15 text-status-completed" },
  workflow: { icon: ZapIcon, tint: "bg-status-planned/15 text-status-planned" },
  ai: { icon: SparklesIcon, tint: "bg-status-planned/15 text-status-planned" },
  teammate: { icon: UserIcon, tint: "bg-highlight text-highlight-foreground" },
  api_key: { icon: UserIcon, tint: "bg-highlight text-highlight-foreground" },
  tuti: { icon: ClockIcon, tint: "bg-muted text-muted-foreground" },
};

/** A step, one line (wrapping when long); its detail (why, or how) on hover, or opened below it. */
type Step = { id: string; at: string; text: string; detail?: string | null; icon: LucideIcon; tint: string };

/**
 * An event's steps, each one line: a run as each workflow that matched ("“No LTDs support” ran"; one that didn't match
 * isn't a step), after why it was about to go to a person where one did (the AI's step: "The AI couldn't answer from the
 * docs"), the spam filter as its verdict, the rest as their sentence.
 */
export function steps(event: Event): Step[] {
  const look = LOOKS[event.actor];
  const step = (text: string, id = event.id, icon = look.icon, tint = look.tint, detail = event.detail) => ({ id, at: event.createdAt, text, detail, icon, tint });
  switch (event.kind) {
    case "workflows_ran": {
      const ran = event.workflows.flatMap((workflow, i) => (workflow.matched ? [step(`“${workflow.name}” ran`, `${event.id}:${i}`, look.icon, look.tint, workflow.what)] : []));
      // Where none matched, the handover's step after it says why (its detail).
      const why = ran.length > 0 && event.reason && ((HANDOVER_REASONS as Record<string, string>)[event.reason] ?? event.reason);
      // In the look of whoever it came from: the person asking, Tuti's cap, else the AI.
      const by = LOOKS[event.reason === "user_asked" ? "user" : event.reason === "too_many_replies" ? "tuti" : "ai"];
      return why ? [step(why.charAt(0).toUpperCase() + why.slice(1), `${event.id}:why`, by.icon, by.tint, null), ...ran] : ran;
    }
    case "spam_filter":
      return [event.text === "let it through" ? step("Spam check passed") : step(`Spam filter ${event.text}`, event.id, ShieldXIcon, "bg-destructive/15 text-destructive")];
    case "handed_over":
      return [step(event.text, event.id, UsersIcon, "bg-status-in-progress/15 text-status-in-progress")];
    case "status":
      // The AI closing it (an automated message): the AI's look, with a check.
      return [event.actor === "ai" ? step(event.text, event.id, CircleCheckIcon) : step(event.who ? `${event.who} ${event.text}` : event.text)];
    default:
      return [step(event.who ? `${event.who} ${event.text}` : event.text)];
  }
}

/** How long, short: "2 s", "40 s", "3 min", "6 h", "2 d". */
export function span(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}

/** The line between two steps, longer the longer between them (on a log scale, so seconds and days both fit). */
const gap = (ms: number) => `${Math.min(0.25 + 0.6 * Math.log10(1 + ms / 10_000), 3).toFixed(2)}rem`;

const subscribe = () => () => {};

/** When, in the viewer's time zone (known only once hydrated): the time today, else the day and the time. */
function When({ at }: { at: string }) {
  const label = useSyncExternalStore(
    subscribe,
    () => {
      const date = new Date(at);
      const time = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
      return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${time}`;
    },
    () => null,
  );
  return <time dateTime={at}>{label}</time>;
}

/** The time it is (once hydrated), read again on each minute. */
let now = Date.now();
const subscribeMinute = (listener: () => void) => {
  now = Date.now();
  const tick = () => {
    now = Date.now();
    listener();
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  const first = setTimeout(() => {
    tick();
    timer = setInterval(tick, 60_000);
  }, 60_000 - (Date.now() % 60_000));
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
};
const useNow = () => useSyncExternalStore(subscribeMinute, () => now, () => null);

/** The line after the last step, down to now: how long they've waited for the team (from their oldest unanswered message), else the time since the last step. */
export function untilNow(at: number, last: string, waiting: string | null) {
  return waiting ? `Waiting for a reply · ${span(Math.max(at - Date.parse(waiting), 0))}` : span(Math.max(at - Date.parse(last), 0));
}

/**
 * The conversation's Activity (docs/plan.md, Inbox automation, W16), under the person in its details: a timeline, oldest
 * first, each step one line, the line between two steps as long as the time between them says, down to now (amber
 * while it waits for the team's reply). "Show earlier" above it. `first`: the newest page, as the page rendered it (a live
 * refresh brings it anew). `started`: when and where it started, its first step once there's nothing earlier.
 */
export function ConversationActivity({
  projectSlug,
  number,
  count,
  first,
  started,
  waiting,
}: {
  projectSlug: string;
  number: number;
  count: number;
  first: Activity;
  started: { at: string; from: string };
  /** Since when they've waited for the team's reply (null when they aren't): the line down to now says how long. */
  waiting: string | null;
}) {
  // The pages before `first` (and the first page as it was when they loaded).
  const [pages, setPages] = useState<Activity[]>([]);
  const [pending, startTransition] = useTransition();
  const trpc = useTRPCClient();
  // "Show earlier" pressed: the step that was first before keeps its place on screen, and takes the focus (the button may
  // be gone with the earliest).
  const list = useRef<HTMLOListElement>(null);
  // (No step shown yet, only runs that matched nothing: the newest step that comes takes it.)
  const keep = useRef<{ id: string | null; top: number } | null>(null);

  const load = (before?: string, limit?: number) =>
    startTransition(async () => {
      const result = await trpc.conversations.activity
        .query({ project: projectSlug, number, ...(before && { before }), ...(limit !== undefined && { limit: Math.min(Math.max(limit, 1), 100) }) })
        .then(
          (activity) => ({ activity }),
          (error: unknown) => ({ error: errorMessage(error, "Couldn't load the activity") }),
        );
      if (!("activity" in result)) {
        keep.current = null;
        toast.error(result.error);
        return;
      }
      const page = result.activity;
      // The first page as shown is kept with them: a refresh brings a `first` without its oldest step, which stays on
      // screen (and keeps any focus) until the read below brings it again.
      setPages((loaded) => (before ? [...(loaded.length > 0 ? loaded : [first]), page] : [page]));
    });

  // Something new (a refresh brought a new `first`) with earlier pages loaded: they're read again as far back as they
  // went, so nothing between the new first page and the earlier ones goes missing.
  const newest = first.events[0]?.id;
  const shownCount = useRef(0);
  useEffect(() => {
    if (pages.length > 0) {
      // ponytail: as far back as 100 rows; past that, the earliest pages start over at Show earlier.
      load(undefined, Math.min(shownCount.current + 20, 100));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when something new happened
  }, [newest]);

  const all = [first, ...pages];
  const seen = new Set<string>();
  const events = all.flatMap((page) => page.events).filter((event) => !seen.has(event.id) && !!seen.add(event.id));
  const next = all.at(-1)?.next ?? null;
  useEffect(() => {
    shownCount.current = events.length;
  });
  const timeline: Step[] = [
    ...(next ? [] : [{ id: "started", at: started.at, text: `Started from ${started.from}`, icon: MessageSquareIcon, tint: "bg-muted text-muted-foreground" }]),
    ...events.toReversed().flatMap(steps),
  ];

  useLayoutEffect(() => {
    const kept = keep.current;
    keep.current = null;
    if (!kept) return;
    const row = kept.id ? list.current?.querySelector<HTMLElement>(`[data-step="${CSS.escape(kept.id)}"]`) : [...(list.current?.querySelectorAll<HTMLElement>("[data-step]") ?? [])].at(-1);
    if (!row) return;
    const scroller = row.closest(".inbox-details-scroll");
    // Kept: it stays where it was on screen. None kept: the newest that came scrolls into view as it takes the focus.
    if (scroller && kept.id) scroller.scrollTop += row.getBoundingClientRect().top - kept.top;
    // Only from the button (or nothing, once it's gone): where they've gone on meanwhile, focus stays.
    const active = document.activeElement;
    if (!active || active === document.body || list.current?.parentElement?.contains(active)) row.focus({ preventScroll: !!kept.id });
  }, [pages]);

  const at = useNow();
  // From the last step; with none shown (runs that matched nothing aren't steps), the newest event, else when it started.
  const lastAt = timeline.at(-1)?.at ?? events[0]?.createdAt ?? started.at;
  const sinceLast = at !== null ? Math.max(at - Date.parse(lastAt), 0) : null;

  return (
    <DetailSection title="Activity" count={count} icon={HistoryIcon} open>
      <section aria-label="Activity" className="inbox-activity flex min-w-0 flex-col gap-2 py-2">
        {next && (
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            disabled={pending}
            focusableWhenDisabled
            onClick={() => {
              const row = list.current?.querySelector<HTMLElement>("[data-step]");
              keep.current = row ? { id: row.dataset.step!, top: row.getBoundingClientRect().top } : { id: null, top: 0 };
              load(next);
            }}
          >
            Show earlier
          </Button>
        )}
          <ol ref={list} aria-busy={pending || undefined} className="flex min-w-0 flex-col">
            {timeline.map((step, i) => {
              const after = timeline[i + 1];
              const between = after ? Date.parse(after.at) - Date.parse(step.at) : null;
              return (
                <li key={step.id} data-step={step.id} tabIndex={-1} className="flex min-w-0 flex-col outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <div className="flex min-w-0 items-start gap-2 text-xs leading-5 group-[.inbox-details-sheet]/details:text-[0.8125rem]">
                    <span aria-hidden className={cn("grid size-5 flex-none place-items-center rounded-full", step.tint)}>
                      <step.icon className="size-3" />
                    </span>
                    {step.detail ? (
                      // One line until opened (a tap, a click or the keyboard); the detail then on a second line.
                      <details className="min-w-0 flex-1">
                        <summary title={step.detail} className="cursor-pointer list-none rounded-sm font-medium break-words outline-none focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                          {step.text}
                        </summary>
                        <p className="text-muted-foreground">{step.detail}</p>
                      </details>
                    ) : (
                      <span className="min-w-0 flex-1 font-medium break-words">{step.text}</span>
                    )}
                    <When at={step.at} />
                  </div>
                  {between !== null && (
                    // The time between this step and the next: a dashed line, as long as it took.
                    <div aria-hidden className="ml-[0.5625rem] flex items-center border-l-2 border-dashed border-border pl-4 text-xs text-muted-foreground" style={{ minHeight: gap(between) }}>
                      {between >= 1000 && span(between)}
                    </div>
                  )}
                </li>
              );
            })}
            {sinceLast !== null && (
              // Down to now: amber while it waits for the team.
              <li className="flex min-w-0 flex-col">
                <div
                  className={cn("ml-[0.5625rem] flex items-center border-l-2 pl-4 text-xs", waiting ? "border-status-under-review/50 text-status-under-review" : "border-dashed border-border text-muted-foreground")}
                  style={{ minHeight: gap(sinceLast) }}
                >
                  {untilNow(at!, lastAt, waiting)}
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <span aria-hidden className={cn("grid size-5 flex-none place-items-center rounded-full", waiting ? "bg-status-under-review/15 text-status-under-review" : "bg-muted text-muted-foreground")}>
                    <ClockIcon className="size-3" />
                  </span>
                  <span className={cn("flex-1 font-medium", waiting && "text-status-under-review")}>Now</span>
                  <When at={new Date(at!).toISOString()} />
                </div>
              </li>
            )}
          </ol>
      </section>
    </DetailSection>
  );
}
