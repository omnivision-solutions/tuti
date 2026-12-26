"use client";

import { cn } from "cn";
import { ChevronDownIcon, ChevronRightIcon, ChevronUpIcon } from "lucide-react";
import Link from "@/components/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { useDecided } from "@/components/autopilot-list";
import { Stopped } from "@/components/autopilot-review";
import { useAutopilotActions } from "@/components/autopilot-actions";
import { AnalyseCodeChangeButton, ScheduledButtons } from "@/components/code-changes";
import { type CollectionItem, CollectionSelect } from "@/components/collection-select";
import { GoesOut } from "@/components/goes-out";
import { CHIPS_ID, focusChipsAfterRefresh, PullRequestChip, VerifyChip } from "@/components/pull-request-chip";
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
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { dismissOrder, type DraftPick, draftPick, lookAgainIn, STILL_AFTER, nothingToShow, partState as statusOf, POST_PART, undoQuestion, updateKind, approvedSays } from "@/lib/autopilot-words";
import type { TargetReview } from "@/server/operations/code-changes";

type Update = TargetReview["actions"][number];

/**
 * The whole article as readers see it, in one view: Changes (every waiting change inline, removed text struck out in
 * red, added text in green) or Article (the new text alone), with "Change 1 of N" and up and down to step between
 * them. `changes` marks each change `data-change` (from 0).
 */
export function ArticleChangesView({ changes, article, count, isNew = false }: { changes: ReactNode; article: ReactNode; count: number; isNew?: boolean }) {
  // A new article opens on its text: its Changes would be all of it, added.
  const [view, setView] = useState<"changes" | "article">(isNew ? "article" : "changes");
  const [stepped, setAt] = useState(0);
  // Fewer changes after a refresh (one dismissed): never past the last.
  const at = Math.max(0, Math.min(stepped, count - 1));
  const body = useRef<HTMLDivElement>(null);
  // The change stepped to is marked (again after a refresh renders them anew), and scrolled to the middle of the screen.
  useEffect(() => {
    if (view !== "changes") {
      return;
    }
    const all = body.current?.querySelectorAll<HTMLElement>("[data-change]") ?? [];
    // One change: nothing to step to, so none marked.
    all.forEach((element, i) => element.toggleAttribute("data-current", count > 1 && i === at));
  }, [at, view, changes, count]);
  const go = (next: number) => {
    setAt(next);
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    body.current?.querySelector(`[data-change="${next}"]`)?.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
  };
  return (
    <section aria-label="The article" className="rounded-xl border bg-card">
      {/* Stays under the menu row on phones while the article scrolls; from tablet width up (no row), at the top of the
          window (under the out-of-credits strip) or, from 48rem of app, of its pane's body. */}
      <div className="sticky top-[calc(3rem+var(--app-top))] topbar:@max-[48rem]/app:top-(--app-top) topbar:@min-[48rem]/app:top-0 z-10 flex flex-wrap items-center gap-2 rounded-t-xl border-b bg-card px-3 py-2">
        <Tabs value={view} onValueChange={(value) => setView(value as "changes" | "article")}>
          <TabsList aria-label="Show">
            <TabsTrigger value="changes">Changes</TabsTrigger>
            <TabsTrigger value="article">Article</TabsTrigger>
          </TabsList>
        </Tabs>
        {view === "changes" && count > 1 && (
          <div className="ml-auto flex items-center gap-1 text-sm text-muted-foreground">
            {/* "2 of 3" on phones, so it fits beside the tabs. */}
            <span aria-live="polite">
              <span className="max-sm:sr-only">Change </span>
              {at + 1} of {count}
            </span>
            <Button variant="ghost" size="icon-sm" aria-label="Previous change" disabled={at === 0} onClick={() => go(at - 1)}>
              <ChevronUpIcon />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label="Next change" disabled={at >= count - 1} onClick={() => go(at + 1)}>
              <ChevronDownIcon />
            </Button>
          </div>
        )}
      </div>
      <div ref={body} className="p-4 sm:p-6">
        {view === "changes" ? changes : article}
      </div>
    </section>
  );
}

/**
 * An article's review: what changed (the overview, folded away), then the whole article (`view`), and one Approve (publishes the
 * changes, asking first only when they hold a teammate's unpublished edit; a new article's, published or saved as a
 * draft) and Dismiss (asking first) for all of it. Each pull request's
 * part is in its chip's popover (`PartChip`). When nothing waiting changes what readers see, it says why: edits
 * out of date (written on an earlier version), with Write them again and Dismiss them; or changes saved back to the
 * published text.
 */
export function ArticleReview({
  projectSlug,
  title,
  isNew,
  revision,
  teammateEdit,
  overview,
  updates,
  view,
  changesReaders,
  outOfDate,
  writing,
  writeFailed,
  analysisOff,
  collections = [],
  proposed = null,
}: {
  projectSlug: string;
  title: string;
  /** A new article's draft (approving publishes it, or writes it as a draft). */
  isNew: boolean;
  /** The newest revision shown: approving publishes this version or nothing. */
  revision: string | null;
  teammateEdit: boolean;
  overview: string;
  updates: Update[];
  view: ReactNode;
  /** Whether its unpublished changes change the article as readers see it. */
  changesReaders: boolean;
  /** Its waiting edits that are out of date: nothing of them shows. */
  outOfDate: string[];
  /** Those of them being written again (their pull request analysed again: queued, or under way). */
  writing: string[];
  /** Why writing them again failed (their pull requests' last analysis), each once. */
  writeFailed: string[];
  /** Why out-of-date edits can't be written again (Autopilot off, AI not set up, the plan): null when they can. */
  analysisOff: string | null;
  /** A new article's draft: where approving can save it (its place as proposed, `proposed`, first; none; each collection). */
  collections?: CollectionItem[];
  /** The value of its place as proposed among `collections` (null: it has none, so no collection). */
  proposed?: string | null;
}) {
  const router = useRouter();
  const actions = useAutopilotActions(projectSlug);
  const markDecided = useDecided();
  const [pending, startTransition] = useTransition();
  const [asking, setAsking] = useState<"approve" | "dismiss" | null>(null);
  // What the dialog asks, kept while it closes (so its words don't change as it fades out).
  const [asked, setAsked] = useState<"approve" | "dismiss">("dismiss");
  if (asking !== null && asking !== asked) {
    setAsked(asking);
  }
  // Once Approve or Dismiss went, the bar with their buttons goes too: focus goes to the pull requests' chip row once the
  // refresh is in, their popovers saying what became of them (unless the list opens the next article and focuses that).
  const went = useRef(false);
  const waiting = updates.filter((update) => update.status === "pending");
  // Where a new article's draft goes: as proposed, or the collection the team picked (last in it), or none.
  // Kept with the place it was picked against: a new place (the page refreshed, or opened on another draft) or a pick
  // no longer offered (a collection deleted) goes back to the place as it stands.
  const against = `${waiting[0]?.id} ${proposed && collections[0]?.label}`;
  const [picked, setPicked] = useState<DraftPick>({ against, value: proposed });
  const collection = draftPick(
    picked,
    against,
    collections.map((item) => item.value),
    proposed,
  );
  const setCollection = (value: string | null) => setPicked({ against, value });
  const scheduled = updates.filter((update) => update.status === "scheduled");
  // One a teammate stopped from going out by itself: who, and when it would have.
  const stopped = waiting.find((update) => update.waitReason?.startsWith("Stopped by"));
  const article = updates.find((update) => update.article)?.article ?? null;
  // Edits on a draft: approving keeps them in it (the team publishes it from Docs).
  const onDraft = !isNew && Boolean(article?.draft);
  // Publishing a teammate's unpublished edit with it can't be taken back (Undo takes out only Autopilot's): it asks first.
  const asksFirst = teammateEdit && !isNew && !onDraft;
  const edits = dismissOrder(updates).length;

  const done = (message: string, warning?: string) => {
    went.current = true;
    focusChipsAfterRefresh();
    if (warning) {
      toast.warning(message, { description: warning });
    } else {
      toast.success(message);
    }
    markDecided();
    router.refresh();
  };
  // A new article: published at once (`publish`), or saved as a draft.
  const approve = (publish = false) =>
    startTransition(async () => {
      // An article's edit: the version reviewed, and whether it was published then (unpublished since, it's refused).
      const result = await actions.apply(
        waiting[0]!.id,
        revision ? { revision, reviewedAs: onDraft ? "draft" : "published" } : { ...(collection !== proposed && { collection }), ...(publish && { publishDraft: true }) },
      );
      went.current = !result.error;
      setAsking(null);
      if (result.error) {
        toast.error(result.error);
        router.refresh();
        return;
      }
      // What happened, as the server says (not as the page loaded).
      const said = approvedSays(result, isNew);
      done(said.message, said.warning);
    });
  // Out of date: each pull request's analysed again (writing its edit on the newest text), or each dismissed.
  const stale = updates.filter((update) => outOfDate.includes(update.id));
  // A pull request's (Verify's fixes have none to analyse again: only dismissed), and each pull request once.
  const writable = stale.filter((update) => update.codeChangeId);
  const rewritable = [...new Set(writable.map((update) => update.codeChangeId!))];
  const isWriting = stale.some((update) => writing.includes(update.id));
  // Written again: analysed anew (it isn't decided: the list doesn't move on). Queued (the job runs later), the notice
  // says it's being written, its button off, and the page looks again every few seconds until it shows. Nothing left
  // on the article (the analysis had nothing for it), the page sends you to Autopilot's list, saying so.
  const writeAgain = () =>
    startTransition(async () => {
      for (const id of rewritable) {
        const result = await actions.analyse(id);
        if (result.error) {
          toast.error(result.error);
          router.refresh();
          return;
        }
      }
      router.refresh();
    });
  // Looked at again until the server says it's no longer being written (done, failed, or its run stopped: 30 minutes),
  // more slowly after 2 minutes, when the notice says it's still being written.
  const [still, setStill] = useState(false);
  useEffect(() => {
    if (!isWriting) {
      return;
    }
    const since = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    const look = () => {
      const elapsed = Date.now() - since;
      if (elapsed >= STILL_AFTER) {
        setStill(true);
      }
      router.refresh();
      timer = setTimeout(look, lookAgainIn(elapsed));
    };
    timer = setTimeout(look, lookAgainIn(0));
    return () => {
      clearTimeout(timer);
      setStill(false);
    };
  }, [isWriting, router]);
  // Nothing of it shows, or one of its edits doesn't (out of date) while others do: said above the article.
  const shown = !isNew && dismissOrder(updates).length > 0 && (!changesReaders || stale.length > 0);
  // The notice goes once its edit shows: had it focus (its button, now gone), the chip row takes it, where that edit's
  // chip says what became of it.
  const noticeFocus = useRef(false);
  useEffect(() => {
    if (!shown && noticeFocus.current && (document.activeElement === document.body || !document.activeElement)) {
      document.getElementById(CHIPS_ID)?.focus();
    }
    if (!shown) {
      noticeFocus.current = false;
    }
  }, [shown]);
  // The newest first: one with another on top of it is refused until that one goes.
  const dismissStale = () =>
    startTransition(async () => {
      for (const update of dismissOrder(stale)) {
        const result = await actions.dismiss(update.id);
        if (result.error) {
          toast.error(result.error);
          router.refresh();
          return;
        }
      }
      done("Dismissed");
    });
  // Every edit still to go out taken out, the newest first (so none is under another), scheduled ones too.
  const dismissAll = () =>
    startTransition(async () => {
      for (const update of dismissOrder(updates)) {
        const result = await actions.dismiss(update.id);
        if (result.error) {
          toast.error(result.error);
          setAsking(null);
          router.refresh();
          return;
        }
      }
      went.current = true;
      setAsking(null);
      done("Dismissed");
    });

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {overview && (
        // Folded away at first: the article's changes below say it at length.
        // Docs' fold: the chevron turns as it opens.
        <details aria-labelledby="what-changed" className="group/changed rounded-xl border bg-card px-4 py-3">
          <summary id="what-changed" className="flex cursor-pointer list-none items-center gap-2 font-semibold [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-open/changed:rotate-90" />
            What changed
          </summary>
          {/* Body size, like the article below it, at a line length that reads. */}
          <p className="max-w-prose pt-2 leading-relaxed text-pretty">{overview}</p>
        </details>
      )}
      {/* Only while something of it still waits: once it's decided, its changes are gone. */}
      {shown && (
        <Alert
          onFocus={() => {
            noticeFocus.current = true;
          }}
          onBlur={(event) => {
            // Moved elsewhere on the page (not lost with its button).
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
              noticeFocus.current = false;
            }
          }}
        >
          <AlertDescription className="flex flex-col items-start gap-2">
            <span aria-live="polite">{nothingToShow(stale.length, { rewritable: writable.length, off: analysisOff, writing: isWriting, still, failed: writeFailed, ...(changesReaders && { of: dismissOrder(updates).length }) })}</span>
            {stale.length > 0 && (
              <span className="flex flex-wrap gap-2">
                {writable.length > 0 && !analysisOff && (
                  <Button variant="outline" size="sm" disabled={pending || isWriting} focusableWhenDisabled onClick={writeAgain}>
                    {isWriting ? "Writing…" : writable.length === 1 ? "Write it again" : "Write them again"}
                  </Button>
                )}
                <Button variant="outline" size="sm" disabled={pending} focusableWhenDisabled onClick={dismissStale}>
                  {stale.length === 1 ? "Dismiss it" : "Dismiss them"}
                </Button>
              </span>
            )}
          </AlertDescription>
        </Alert>
      )}
      {view}
      {/* One bar: while any edit waits for someone, none goes out by itself (Approve takes them all). */}
      {scheduled.length > 0 && waiting.length === 0 && (
        <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-col gap-2 border-t bg-card px-4 py-3 @min-[48rem]/app:-mx-8 @min-[48rem]/app:-mb-7 @min-[48rem]/app:px-8 sm:flex-row sm:items-center sm:justify-between clear-of-launcher">
          <p className="text-sm font-medium">
            <GoesOut at={scheduled[0]!.dueAt!} />
            {teammateEdit && <span className="block font-normal text-muted-foreground">Includes your team&apos;s unpublished edit: it waits for you</span>}
          </p>
          <ScheduledButtons
            projectSlug={projectSlug}
            actionIds={scheduled.map((update) => update.id)}
            emails={0}
            posts={0}
            disabled={pending}
            // (A new article's draft goes out in a moment: Dismiss can't catch it, so it isn't offered.)
            before={(busy) =>
              !isNew && (
              <Button variant="outline" size="sm" disabled={pending || busy} focusableWhenDisabled onClick={() => setAsking("dismiss")}>
                Dismiss
              </Button>
            )}
          />
        </div>
      )}
      {waiting.length > 0 && (
        // Stays at the bottom of the screen while the article scrolls.
        <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-col gap-2 border-t bg-card px-4 py-3 @min-[48rem]/app:-mx-8 @min-[48rem]/app:-mb-7 @min-[48rem]/app:px-8 sm:flex-row sm:items-center sm:justify-end clear-of-launcher">
          {(stopped || teammateEdit) && (
            <p className="text-sm text-muted-foreground">
              {stopped && <Stopped by={stopped.waitReason!} at={stopped.wouldHaveGoneOutAt ?? null} />}
              {stopped && teammateEdit && <br />}
              {teammateEdit && "Includes your team's unpublished edit"}
            </p>
          )}
          {/* Its waiting changes in the editor (saved there, they're the team's too), leading back here. */}
          {article && !isNew && (
            <Link href={`/app/${projectSlug}/help-center/${article.slug}?from=autopilot`} className={cn(buttonVariants({ variant: "ghost" }), "w-full sm:mr-auto sm:w-auto")}>
              {onDraft ? "Edit the draft" : "Edit before publishing"}
            </Link>
          )}
          {isNew && collections.length > 0 && (
            <div className="flex w-full items-center gap-2 sm:mr-auto sm:w-auto">
              <span id="draft-collection-label" className="shrink-0 text-sm text-muted-foreground">
                Collection
              </span>
              <CollectionSelect items={collections} value={collection} onChange={setCollection} labelledBy="draft-collection-label" disabled={pending} className="w-full min-w-0 sm:w-64" />
            </div>
          )}
          <Button variant="outline" className="w-full sm:w-auto" disabled={pending} focusableWhenDisabled onClick={() => setAsking("dismiss")}>
            Dismiss
          </Button>
          {isNew ? (
            // Approve and publish, and in its menu Approve as a draft (only the team sees it, to publish from the help center).
            <div className="inline-flex w-full items-center rounded-lg shadow-xs sm:w-auto">
              <Button className="flex-1 rounded-r-none border-r-0 bg-clip-border shadow-none" disabled={pending} focusableWhenDisabled onClick={() => approve(true)}>
                Approve and publish
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      size="icon"
                      className="rounded-l-none border-l border-l-primary-foreground/25 bg-clip-border shadow-none"
                      aria-label="More ways to approve"
                      disabled={pending}
                      focusableWhenDisabled
                    />
                  }
                >
                  <ChevronDownIcon />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-max">
                  <DropdownMenuItem onClick={() => approve()}>Approve as a draft</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ) : (
            <Button className="w-full sm:w-auto" disabled={pending} focusableWhenDisabled onClick={() => (asksFirst ? setAsking("approve") : approve())}>
              {onDraft ? "Approve" : "Approve and publish"}
            </Button>
          )}
        </div>
      )}
      {/* Nothing waits: the page's outcome says what became of it, with Open the article. */}
      {/* Dismissing can't be taken back, nor publishing a teammate's edit: they ask first. */}
      <AlertDialog open={asking !== null} onOpenChange={(open) => !pending && !open && setAsking(null)}>
        <AlertDialogContent closeDisabled={pending} finalFocus={() => !went.current}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {asked === "approve" ? `Publish “${title}”?` : isNew ? "Dismiss this draft?" : `Dismiss ${edits === 1 ? "this edit" : `these ${edits} edits`}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {asked === "approve"
                ? "Its changes include your team's unpublished edit, which goes live too."
                : isNew
                ? "It isn't written, and isn't suggested again for this pull request."
                : onDraft
                  ? `${edits === 1 ? "Its changes come" : "Their changes come"} out of the draft. The rest of it stays.`
                  : "Their changes come out of the article. Anything else in its unpublished changes stays."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={pending} onClick={asked === "approve" ? () => approve() : dismissAll}>
              {asked === "approve" ? (pending ? "Publishing…" : "Publish") : pending ? "Dismissing…" : "Dismiss"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

type PullRequest = TargetReview["pullRequests"][number];
type Verification = NonNullable<Update["verification"]>;

/**
 * A pull request's chip on an article's or a post's review (or a Verify run's), its part in it in its popover: why
 * (a post's: what it is), what became of it, and Dismiss while it waits, Write it again once it's out of date, Undo
 * once it went out. Out of date, the chip says so. Once one of them went, focus goes to the chip row (the chip may be
 * gone).
 */
export function PartChip({
  projectSlug,
  updates,
  all = updates,
  canAnalyse,
  writing = [],
  reach,
  also = [],
  ...of
}: {
  projectSlug: string;
  updates: Update[];
  /** Every update on the review: a post's Undo says first when it undoes other pull requests' parts with it. */
  all?: Update[];
  canAnalyse: boolean;
  /** Its out-of-date edits being written again (as the review's notice says): Write it again is off meanwhile. */
  writing?: string[];
  /** How many its post or article reaches now, for a part that waits because it reaches many. */
  reach?: number | null;
  /** What else its pull request updates that still waits (codeChanges.target's `also`), each with its review's path. */
  also?: TargetReview["also"];
} & ({ pr: PullRequest } | { verification: Verification; articleSlug: string })) {
  const router = useRouter();
  const actions = useAutopilotActions(projectSlug);
  const markDecided = useDecided();
  const [working, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [asked, setAsked] = useState<Update | null>(null);
  // Closed by what it did (its button gone, the chip moved or hidden): focus goes to the chip row once the refresh is
  // in; closed otherwise, back to the chip.
  const went = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    went.current = true;
    focusChipsAfterRefresh();
    setOpen(false);
  };
  const run = (act: () => Promise<{ error?: string }>, message: string) =>
    startTransition(async () => {
      const result = await act();
      setUndoing(false);
      if (result.error) {
        toast.error(result.error);
      } else {
        toast.success(message);
        close();
        markDecided();
      }
      router.refresh();
    });
  const part = {
    open,
    onOpenChange: (next: boolean) => {
      went.current = false;
      setOpen(next);
    },
    finalFocus: () => !went.current,
    trigger,
    outOfDate: updates.some((update) => update.status === "stale"),
    children: [
      ...updates.map((update) => (
      <div key={update.id} className="flex flex-col gap-1.5 border-t pt-2">
        {(POST_PART.has(update.kind) || update.kind === "links") && <p className="text-xs font-medium">{updateKind(update)}</p>}
        {update.reason && <p className="break-words">{update.reason}</p>}
        <p className="text-xs text-muted-foreground">{statusOf(update, reach)}</p>
        <div className="flex flex-wrap gap-2">
          {update.status === "stale" && canAnalyse && update.codeChangeId && (
            <AnalyseCodeChangeButton
              projectSlug={projectSlug}
              codeChangeId={update.codeChangeId}
              label={writing.includes(update.id) ? "Writing…" : "Write it again"}
              disabled={writing.includes(update.id)}
              queued="Writing it again… It shows here once it's written."
              onDone={() => {
                close();
                router.refresh();
              }}
            />
          )}
          {/* Out of date ones too: one the previous release wrote, or one that can't be written again, is still dismissed here. */}
          {/* A post's part going out by itself too: only its part comes out of the post's update. */}
          {(((update.status === "pending" || update.status === "stale") && update.kind === "article_edit") ||
            ((update.status === "pending" || update.status === "scheduled") && POST_PART.has(update.kind))) && (
            <Button variant="outline" size="sm" disabled={working} focusableWhenDisabled onClick={() => run(() => actions.dismiss(update.id), "Dismissed")}>
              Dismiss
            </Button>
          )}
          {update.canUndo && (
            <Button
              variant="outline"
              size="sm"
              disabled={working}
              focusableWhenDisabled
              onClick={() => {
                // The dialog hands focus back: to the chip if it's cancelled.
                setOpen(false);
                setAsked(update);
                setUndoing(true);
              }}
            >
              Undo
            </Button>
          )}
        </div>
      </div>
      )),
      ...also.map((other) => (
        <p key={`also ${other.path}`} className="border-t pt-2 text-xs text-muted-foreground">
          Also from PR #{other.number}:{" "}
          <Link href={`/app/${projectSlug}/code-changes/${other.path}`} className="text-foreground underline underline-offset-4">
            {other.title}
          </Link>
          {other.stale && " (out of date)"}
        </p>
      )),
    ],
  };
  return (
    <>
      {"pr" in of ? <PullRequestChip projectSlug={projectSlug} pr={of.pr} part={part} /> : <VerifyChip projectSlug={projectSlug} articleSlug={of.articleSlug} verification={of.verification} part={part} />}
      <AlertDialog open={undoing} onOpenChange={(next) => !working && setUndoing(next)}>
        <AlertDialogContent closeDisabled={working} finalFocus={() => (went.current ? false : trigger.current)}>
          <AlertDialogHeader>
            <AlertDialogTitle>{asked && undoQuestion(asked, all).title}</AlertDialogTitle>
            <AlertDialogDescription>{asked && undoQuestion(asked, all).description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={working}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={working} onClick={() => asked && run(() => actions.undo(asked.id), "Undone")}>
              {working ? "Undoing…" : "Undo"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
