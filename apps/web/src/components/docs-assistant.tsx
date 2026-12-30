"use client";

import {
  ArrowUpIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  LightbulbIcon,
  type LucideIcon,
  MessageCircleIcon,
  PencilLineIcon,
  SendHorizontalIcon,
  SparklesIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  Trash2Icon,
  UserRoundIcon,
} from "lucide-react";
import Link from "@/components/link";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { AnswerSources, AnswerText, AskAPerson } from "@/components/docs-answer";
import { askedFrom, type DocsAssistant, DocsAssistantContext, readingArticle, useDocsAssistant } from "@/components/docs-assistant-context";
import { usePortalHref, usePortalSlug } from "@/components/portal-base";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { WidgetClose } from "@/components/widget-close";
import { useWidgetSignIn } from "@/components/widget-feedback";
import { somethingOpen, typing, useShortcutLabel } from "@/lib/shortcut-keys";
import { MAX_QUESTION, widgetSourceHref } from "@/lib/widget-docs";
import { WIDGET_ASK_MESSAGE, WIDGET_ASK_READY_MESSAGE } from "@/lib/widget-messages";
import { useAskAi } from "@/components/ask-ai-calls";
import type { DocsAnswer } from "@/server/operations/docs-ask";

/** One turn of the conversation: what they asked, and the answer once it's come (or why it didn't). */
type Turn = { key: string; question: string; answer?: DocsAnswer; error?: string; rated?: boolean; /** Passed to the team (Ask a person): once. */ escalated?: boolean; /** Asked on its own, following up on nothing (a new message in Messages). */ fresh?: boolean };

/** The longest post title (MAX_POST_TITLE): "Post feedback" starts a post with the question as its title. */
const MAX_TITLE = 120;

/**
 * Kept for the tab's session, so the conversation survives going to an article and back; per reader
 * (the signed-in account, the one the customer's site signs in to the widget, or "anonymous"), so
 * whoever signs in next in the same tab doesn't see it.
 */
const storageKey = (slug: string, viewer: string) => `tuti:docs-assistant:${slug}:${viewer}`;

function storedTurns(slug: string, viewer: string): Turn[] {
  if (typeof window === "undefined") {
    return [];
  }
  try {
    const turns = JSON.parse(window.sessionStorage.getItem(storageKey(slug, viewer)) ?? "[]") as Turn[];
    return Array.isArray(turns) ? turns.filter((turn) => turn.answer || turn.error) : [];
  } catch {
    return [];
  }
}

/** The answer a new question follows up on: the latest that was asked (an "I don't know" too). */
const lastAsked = (turns: Turn[]) => turns.findLast((turn) => turn.answer)?.answer?.id;

/**
 * The widget's docs assistant, the one place AI answers are a conversation (the portal's Ask AI opens it too: Tuti.open({ ask })).
 * It takes the panel. Its Help center's "Ask AI", Messages' AI first, and the page around the panel (by message, once this
 * says it's listening: a question, or none to just open it, after a question and answer from elsewhere to follow up on) open it. Each question follows up on the ones before (docs.ask's `followUpTo`: the server reads the earlier turns,
 * the browser only names the last). Answers come with their sources (opening in the panel's Help center) and a thumbs up or down,
 * "I don't know" with posting it as feedback (`feedbackPath`, the Feedback tab), and each with Ask a person (`askAPerson`). Its
 * header is a screen's under a tab: Back (to the tab under it, the conversation kept), its title, the trash and the widget's
 * Close. The trash clears the conversation; the next question starts a new one.
 */
export function DocsAssistantProvider({
  projectName,
  viewer,
  feedbackPath,
  askAPerson,
  children,
}: {
  projectName: string;
  /** Who's reading: their account's id, or null signed out (each has a conversation of their own). */
  viewer: string | null;
  feedbackPath: string | null;
  askAPerson: { email: string } | null;
  children: React.ReactNode;
}) {
  const { askDocs } = useAskAi();
  const slug = usePortalSlug();
  // In the page's language on the portal; English in the widget, for now (the root layout's messages).
  const t = useTranslations("answers");
  const [open, setOpen] = useState(false);
  // What had focus when it opened, for it to go back to; in the widget's Messages that may be gone by then (sending went
  // back to the list), and the page's mark (data-assistant-return, its New message) takes it instead.
  const opener = useRef<HTMLElement | null>(null);
  const show = useCallback(() => {
    const focused = document.activeElement;
    // Asked from its own box (a follow-up), it's open already: what opened it stays the opener.
    if (!(focused instanceof HTMLElement && focused.closest('[data-slot="sheet-content"]'))) {
      opener.current = focused instanceof HTMLElement ? focused : null;
    }
    setOpen(true);
  }, []);
  // In the widget, without the portal's sign-in: whoever the customer's site signs in (Tuti.identify),
  // asked once the assistant is first opened, since each asking costs the customer's app a token.
  const [opened, setOpened] = useState(false);
  if (open && !opened) {
    setOpened(true);
  }
  // As the exchange lands, not once the panel is read again: the conversation is kept in the tab, under who's reading.
  const { signedInNow: signedIn } = useWidgetSignIn(slug, !viewer && opened);
  const reader = viewer ?? (signedIn ? `widget:${signedIn.id}` : "anonymous");
  const key = storageKey(slug, reader);
  const [turns, setTurns] = useState<Turn[]>(() => storedTurns(slug, reader));
  // The turns asked on this page (not restored from the tab's storage).
  const [askedHere, setAskedHere] = useState<string[]>([]);
  // Where they were kept as nobody's, to remove: a new one each time (the same key can come again).
  const [leftBehind, setLeftBehind] = useState<{ key: string } | null>(null);
  // Someone else now (signed in or out without a reload): their own conversation. Except questions
  // asked on this page before the widget's sign-in came back: they're the person's it names, so
  // they go with them, after what that person asked before in this tab; what an earlier reader
  // left in it doesn't.
  const [shownFor, setShownFor] = useState(key);
  if (shownFor !== key) {
    setShownFor(key);
    const carried = turns.filter((turn) => askedHere.includes(turn.key));
    if (carried.length > 0 && shownFor === storageKey(slug, "anonymous") && signedIn) {
      setTurns([...storedTurns(slug, reader), ...carried]);
      setLeftBehind({ key: shownFor });
    } else {
      setTurns(storedTurns(slug, reader));
    }
  }
  useEffect(() => {
    if (leftBehind) {
      try {
        window.sessionStorage.removeItem(leftBehind.key);
      } catch {
        // Storage blocked: nothing was kept there.
      }
    }
  }, [leftBehind]);
  // The turns as they are now, for asking without waiting for a render.
  const turnsRef = useRef(turns);
  useEffect(() => {
    turnsRef.current = turns;
    try {
      window.sessionStorage.setItem(key, JSON.stringify(turns.filter((turn) => turn.answer || turn.error)));
    } catch {
      // Storage blocked or full: the conversation just won't outlive the page.
    }
  }, [key, turns]);

  const update = useCallback((key: string, patch: Partial<Turn>) => setTurns((all) => all.map((turn) => (turn.key === key ? { ...turn, ...patch } : turn))), []);

  /** Asks `question` as turn `key` (new, or one to try again), following up on the turns before it. */
  const run = useCallback(
    async (turn: string, question: string, before: Turn[]) => {
      try {
        const followUpTo = lastAsked(before);
        const from = askedFrom();
        const article = readingArticle();
        const result = await askDocs(slug, question, from, followUpTo, article);
        // The conversation isn't theirs any more (a new reader cookie): asked afresh, as a new one.
        if (followUpTo && "code" in result && result.code === "not_found") {
          const fresh = await askDocs(slug, question, from, undefined, article);
          // Only into the conversation it was asked in: not someone else's, signed in meanwhile.
          setTurns((all) => (all.some((each) => each.key === turn) ? [{ key: turn, question, ...("error" in fresh ? { error: fresh.error } : { answer: fresh }) }] : all));
          return;
        }
        update(turn, "error" in result ? { error: result.error } : { answer: result, error: undefined });
      } catch {
        // Offline, or the server failed: not "Thinking…" forever.
        update(turn, { error: t("unreachable") });
      }
    },
    [askDocs, slug, update, t],
  );

  const assistant = useMemo<DocsAssistant>(
    () => ({
      ask: (question, { fresh = false } = {}) => {
        const trimmed = question.trim();
        show();
        if (!trimmed) {
          return;
        }
        const before = fresh ? [] : turnsRef.current;
        const turn = crypto.randomUUID();
        setAskedHere((keys) => [...keys, turn]);
        setTurns((all) => [...all, { key: turn, question: trimmed, ...(fresh && { fresh }) }]);
        void run(turn, trimmed, before);
      },
      open: show,
      continueWith: (question, answer) => {
        setTurns((all) => (all.some((turn) => turn.answer?.id === answer.id) ? all : [...all, { key: crypto.randomUUID(), question, answer }]));
        show();
      },
    }),
    [run, show],
  );

  // Asked by the page around the panel (Tuti.open({ ask }), the portal's Ask AI): by message, once it hears this is listening.
  // A question and answer from elsewhere (a search's "Ask a follow-up") come first, to follow up on.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; ask?: unknown; turn?: unknown } | null;
      if (event.source !== window.parent || data?.type !== WIDGET_ASK_MESSAGE || typeof data.ask !== "string") {
        return;
      }
      // Only a turn shaped as an answer is (the page's, so nothing it couldn't show itself), or the conversation would break.
      const turn = data.turn as { question?: unknown; answer?: Partial<Record<keyof DocsAnswer, unknown>> } | null | undefined;
      const answered = turn?.answer;
      if (
        typeof turn?.question === "string" &&
        answered &&
        typeof answered.id === "string" &&
        typeof answered.status === "string" &&
        Array.isArray(answered.sources) &&
        (typeof answered.answer === "string" || answered.answer === null || answered.answer === undefined)
      ) {
        const { question, answer } = turn as { question: string; answer: DocsAnswer };
        setTurns((all) => (all.some((each) => each.answer?.id === answer.id) ? all : [...all, { key: crypto.randomUUID(), question, answer }]));
      }
      if (data.ask.trim()) {
        assistant.ask(data.ask.slice(0, MAX_QUESTION));
      } else {
        assistant.open();
      }
    };
    window.addEventListener("message", onMessage);
    // Saying which page, so the loader doesn't take it from one it has replaced; and that it's stopped, as the page goes.
    const stopped = () => window.parent.postMessage({ type: WIDGET_ASK_READY_MESSAGE, listening: false }, "*");
    if (window.parent !== window) {
      window.parent.postMessage({ type: WIDGET_ASK_READY_MESSAGE, href: window.location.href }, "*");
      window.addEventListener("pagehide", stopped);
    }
    return () => {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("pagehide", stopped);
    };
  }, [assistant]);

  const retry = (turn: Turn) => {
    const before = turn.fresh ? [] : turnsRef.current.slice(0, turnsRef.current.findIndex((each) => each.key === turn.key));
    update(turn.key, { answer: undefined, error: undefined });
    void run(turn.key, turn.question, before);
  };

  return (
    <DocsAssistantContext.Provider value={assistant}>
      {children}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="right"
          showCloseButton={false}
          finalFocus={() => (opener.current?.isConnected ? opener.current : (document.querySelector<HTMLElement>("[data-assistant-return]") ?? true))}
          // On the panel's surface (its card), as the screens under a tab: in the dark a popover's is a shade lighter.
          className="w-full gap-0 bg-card p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
          <AssistantPanel
            projectName={projectName}
            turns={turns}
            feedbackPath={feedbackPath}
            askAPerson={askAPerson}
            onAsk={assistant.ask}
            onRetry={retry}
            onRated={(turn, helpful) => update(turn.key, { rated: helpful })}
            onEscalated={(turn) => update(turn.key, { escalated: true })}
            onClear={() => setTurns([])}
            onLeave={() => setOpen(false)}
          />
        </SheetContent>
      </Sheet>
    </DocsAssistantContext.Provider>
  );
}

function AssistantPanel({
  projectName,
  turns,
  feedbackPath,
  askAPerson,
  onAsk,
  onRetry,
  onRated,
  onEscalated,
  onClear,
  onLeave,
}: {
  projectName: string;
  turns: Turn[];
  feedbackPath: string | null;
  askAPerson: { email: string } | null;
  onAsk: (question: string) => void;
  onRetry: (turn: Turn) => void;
  onRated: (turn: Turn, helpful: boolean) => void;
  onEscalated: (turn: Turn) => void;
  onClear: () => void;
  onLeave: () => void;
}) {
  const [draft, setDraft] = useState("");
  const field = useRef<HTMLInputElement>(null);
  /** "Rephrase your question": the question back in the box, to edit and ask again. */
  const rephrase = (question: string) => {
    setDraft(question);
    field.current?.focus();
  };
  const t = useTranslations("answers");
  const widget = useTranslations("widget");
  // Not in an inline panel (WidgetClose), as WidgetBar's.
  const inline = useSearchParams().get("display") === "inline";
  const end = useRef<HTMLDivElement>(null);
  const thinking = turns.some((turn) => !turn.answer && !turn.error);
  // The latest turn in view as it's asked and as its answer comes.
  const latest = turns.at(-1);
  // In braces: browsers may return a promise from scrollIntoView, which an effect mustn't return.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [turns.length, latest?.answer, latest?.error]);

  const send = (event: FormEvent) => {
    event.preventDefault();
    if (!draft.trim() || thinking) {
      return;
    }
    onAsk(draft);
    setDraft("");
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* The header of a screen under a tab (WidgetBar's row: its paddings, title and icon buttons), drawn here rather than
          with WidgetBar: that one is pinned in the panel's scroller with a link Back and a plain title, and this is the
          sheet's own row, where Back closes the sheet (back to the tab under it), the title is the dialog's name, and Clear
          sits before Close. Close is the widget's, as on every screen; Escape closes the assistant alone first. */}
      <div className="flex items-center gap-1 border-b py-2 pr-4 pl-2">
        <SheetClose render={<Button variant="ghost" size="icon-sm" aria-label={widget("back")} />}>
          <ChevronLeftIcon aria-hidden className="size-[1.125rem]" />
        </SheetClose>
        <SheetTitle className="min-w-0 flex-1 truncate font-semibold">{t("assistant")}</SheetTitle>
        <SheetDescription className="sr-only">{t("assistantDescription", { name: projectName })}</SheetDescription>
        <Button variant="ghost" size="icon-sm" aria-label={t("clear")} disabled={turns.length === 0 || thinking} onClick={onClear}>
          <Trash2Icon />
        </Button>
        <WidgetClose inline={inline} over />
      </div>
      <div role="log" aria-label={t("conversation")} aria-busy={thinking} className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 py-5">
        {turns.length === 0 && (
          <div className="m-auto flex max-w-xs flex-col items-center gap-2 text-center text-sm text-muted-foreground">
            <SparklesIcon aria-hidden className="size-6" />
            <p>{t("empty", { name: projectName })}</p>
          </div>
        )}
        {turns.map((turn) => (
          <div key={turn.key} className="flex flex-col gap-4">
            <p className="ml-auto max-w-[85%] rounded-2xl bg-muted px-4 py-2.5 break-words">{turn.question}</p>
            <AssistantReply
              turn={turn}
              feedbackPath={feedbackPath}
              askAPerson={askAPerson}
              onRetry={() => onRetry(turn)}
              onRated={(helpful) => onRated(turn, helpful)}
              onEscalated={() => onEscalated(turn)}
              onLeave={onLeave}
              onRephrase={() => rephrase(turn.question)}
            />
          </div>
        ))}
        <div ref={end} />
      </div>
      <form onSubmit={send} className="flex items-center gap-2 border-t p-3">
        <Input
          ref={field}
          autoFocus
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          maxLength={300}
          placeholder={t("placeholder")}
          aria-label={turns.length > 0 ? t("askFollowUp") : t("askQuestion")}
          className="h-11 flex-1"
        />
        <Button type="submit" size="lg" disabled={!draft.trim() || thinking} aria-label={t("send")}>
          <SendHorizontalIcon />
          <span className="max-sm:sr-only">{t("send")}</span>
        </Button>
      </form>
    </div>
  );
}

function AssistantReply({
  turn,
  feedbackPath,
  askAPerson,
  onRetry,
  onRated,
  onEscalated,
  onLeave,
  onRephrase,
}: {
  turn: Turn;
  feedbackPath: string | null;
  askAPerson: { email: string } | null;
  onRetry: () => void;
  onRated: (helpful: boolean) => void;
  onEscalated: () => void;
  onLeave: () => void;
  onRephrase: () => void;
}) {
  const { rateDocsAnswer } = useAskAi();
  const slug = usePortalSlug();
  const at = usePortalHref();
  const t = useTranslations("answers");
  const [rating, setRating] = useState(false);
  const justRated = useRef(false);
  const { answer, error } = turn;

  if (error) {
    return (
      <div className="flex flex-col items-start gap-2 text-sm">
        {/* Passed to the team, it isn't asked again: that would be a second way to the team for it. */}
        {!turn.escalated && (
          <>
            <p className="text-destructive">{error}</p>
            <Button variant="outline" size="sm" onClick={onRetry}>
              {t("tryAgain")}
            </Button>
          </>
        )}
        {/* Where Messages asks the AI first, the team is still a way through: the question as it was, unanswered. */}
        {askAPerson && (
          <AskAPerson
            projectSlug={slug}
            questionId={null}
            question={turn.question}
            defaultEmail={askAPerson.email}
            widget
            sent={turn.escalated}
            onSent={onEscalated}
            onLeave={onLeave}
          />
        )}
      </div>
    );
  }
  if (!answer) {
    return (
      <p role="status" className="flex items-center gap-2 text-muted-foreground">
        <SparklesIcon aria-hidden className="size-4 animate-pulse" />
        {t("thinking")}
      </p>
    );
  }
  const person = askAPerson && (
    <AskAPerson
      projectSlug={slug}
      questionId={answer.id}
      question={turn.question}
      defaultEmail={askAPerson.email}
      widget
      sent={turn.escalated}
      onSent={onEscalated}
      onLeave={onLeave}
    />
  );
  // An article, or an API reference's operation ("<reference>/<operation>"), opens in the panel's Help center.
  const sourceHref = (slug: string) => at(widgetSourceHref(slug));
  if (answer.status === "failed") {
    return (
      <div className="flex flex-col items-start gap-2 text-sm">
        <p className="text-muted-foreground">{t("failedShort")}</p>
        {!turn.escalated && (
          <Button variant="outline" size="sm" onClick={onRetry}>
            {t("tryAgain")}
          </Button>
        )}
        {person}
        {answer.sources.length > 0 && <AnswerSources sources={answer.sources} href={sourceHref} onOpen={onLeave} />}
      </div>
    );
  }
  const feedbackHref = feedbackPath && at(`${feedbackPath}${feedbackPath.includes("?") ? "&" : "?"}${new URLSearchParams({ title: turn.question.slice(0, MAX_TITLE) })}`);
  // Nothing in the docs answers it: what they can do instead, a row each (the team, where it takes messages; feedback, where
  // it's on; asking again in other words).
  if (answer.status === "no_answer") {
    return (
      <div className="flex flex-col gap-2">
        <p className="font-semibold">{t("noAnswer")}</p>
        <p className="text-sm text-muted-foreground">{t("noAnswerOptions")}</p>
        <div className="flex flex-col gap-1.5">
          {askAPerson && (
            <AskAPerson
              projectSlug={slug}
              questionId={answer.id}
              question={turn.question}
              defaultEmail={askAPerson.email}
              widget
              sent={turn.escalated}
              onSent={onEscalated}
              onLeave={onLeave}
              trigger={(open) => <OptionRow icon={UserRoundIcon} name={t("askTeam")} hint={t("askTeamHint")} onClick={open} />}
            />
          )}
          {feedbackHref && <OptionRow icon={LightbulbIcon} name={t("postAsFeedbackRow")} hint={t("postAsFeedbackHint")} href={feedbackHref} onClick={onLeave} />}
          <OptionRow icon={PencilLineIcon} name={t("rephrase")} hint={t("rephraseHint")} onClick={onRephrase} />
        </div>
      </div>
    );
  }
  if (answer.status !== "answered") {
    return (
      <div className="flex flex-col gap-2">
        <p className="font-semibold">
          {answer.status === "unavailable" ? t("unavailable") : t("cantHelp")}
        </p>
        <p className="text-sm text-muted-foreground">
          {answer.status === "unavailable" ? t("mayHelp") : t("postIt")}
        </p>
        {/* The project's AI is paused (out of credits): the closest articles instead. */}
        {answer.status === "unavailable" && answer.sources.length > 0 && <AnswerSources sources={answer.sources} href={sourceHref} onOpen={onLeave} />}
        <div className="flex flex-wrap items-center gap-2">
          {feedbackHref && (
            <Link href={feedbackHref} onClick={onLeave} className={buttonVariants({ variant: "outline", size: "sm" })}>
              {t("postAsFeedback")}
            </Link>
          )}
          {person}
        </div>
      </div>
    );
  }
  const rate = async (helpful: boolean) => {
    setRating(true);
    try {
      const result = await rateDocsAnswer(slug, answer.id, helpful);
      if (!result.error) {
        justRated.current = true;
        onRated(helpful);
      }
    } catch {
      // Offline, or the server failed: the buttons stay, to try again.
    } finally {
      setRating(false);
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <AnswerText text={answer.answer ?? ""} />
      <div className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
        {turn.rated === undefined ? (
          <>
            <Button variant="ghost" size="icon-sm" aria-label={t("helpful")} disabled={rating} focusableWhenDisabled onClick={() => void rate(true)}>
              <ThumbsUpIcon />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label={t("notHelpful")} disabled={rating} focusableWhenDisabled onClick={() => void rate(false)}>
              <ThumbsDownIcon />
            </Button>
          </>
        ) : (
          // Focus moves here from the button that's gone, only just after rating (not on an earlier turn shown again).
          <p
            tabIndex={-1}
            ref={(thanks) => {
              if (thanks && justRated.current) {
                justRated.current = false;
                // Only where focus fell to the page with the button: not if the reader moved on while it saved.
                if (document.activeElement === document.body) thanks.focus();
              }
            }}
            className="outline-none"
          >
            {t("thanks")}
          </p>
        )}
        {/* Always there: Messages asks the AI first, and the team is a way through. */}
        {person}
      </div>
      <AnswerSources sources={answer.sources} href={sourceHref} onOpen={onLeave} />
    </div>
  );
}

/**
 * One of "I don't know"'s options: its name, and a line under it on what it does. The line is the row's description to the
 * ear, so its name stays the option's. A link with `href`, else a button.
 */
function OptionRow({ icon: Icon, name, hint, href, onClick }: { icon: LucideIcon; name: string; hint: string; href?: string; onClick: () => void }) {
  const hintId = useId();
  const className =
    "flex w-full items-center gap-3 rounded-lg border bg-background px-3 py-2 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50";
  const content = (
    <>
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="font-medium">{name}</span>
        <span id={hintId} aria-hidden className="text-xs text-muted-foreground">
          {hint}
        </span>
      </span>
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </>
  );
  return href ? (
    <Link href={href} onClick={onClick} aria-describedby={hintId} className={className}>
      {content}
    </Link>
  ) : (
    <button type="button" onClick={onClick} aria-describedby={hintId} className={className}>
      {content}
    </button>
  );
}

/**
 * In the widget's Docs tab: "Ask AI", opening the assistant as it was, or with `question` (a search),
 * "Ask AI: <question>", asking it there (`onAsk` then too). Nothing without an assistant.
 */
export function AskAIButton({ question, onAsk, className }: { question?: string; onAsk?: () => void; className?: string }) {
  const assistant = useDocsAssistant();
  const t = useTranslations("answers");
  if (!assistant) {
    return null;
  }
  if (!question) {
    return (
      <Button type="button" variant="outline" onClick={assistant.open} className={className}>
        <SparklesIcon />
        {t("askAI")}
      </Button>
    );
  }
  return (
    <button
      type="button"
      onClick={() => {
        onAsk?.();
        assistant.ask(question);
      }}
      className="flex w-full items-center gap-2 rounded-lg bg-muted px-3 py-2.5 text-left text-sm transition-colors hover:bg-accent"
    >
      <SparklesIcon aria-hidden className="size-4 shrink-0" />
      <span className="shrink-0 font-medium">{t("askAIColon")}</span>
      <span className="truncate text-muted-foreground">{question}</span>
    </button>
  );
}

/** Where the project answers messages (supportContact): Messages in the widget, and its email address. */
export type SupportContact = { messages: boolean; email: string | null };

/** The docs' home's "Can't find it?": "Contact us", where the project answers messages (ContactUsLink). Its search has Ask AI. */
export function CantFindIt({ support }: { support: SupportContact }) {
  const t = useTranslations("answers");
  return (
    <section
      aria-labelledby="cant-find-it"
      className="flex flex-wrap items-center gap-4 rounded-xl bg-secondary p-5 sm:flex-nowrap sm:px-6"
    >
      <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-lg bg-card max-sm:hidden">
        <MessageCircleIcon className="size-5" />
      </span>
      <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
        <h2 id="cant-find-it" className="font-sans text-[1.0625rem] font-semibold">
          {t("cantFind")}
        </h2>
        <p className="text-[0.9375rem] text-muted-foreground">{t("write")}</p>
      </div>
      <ContactUsLink support={support} className={buttonVariants({ variant: "ghost", className: "shrink-0 font-semibold portal:hover:bg-secondary-hover" })}>
        {t("contactUs")}
      </ContactUsLink>
    </section>
  );
}

/**
 * An article's "Ask a question" bar, as Mintlify's: held at the bottom of the window in the article's column (its natural
 * place the article's end, so it never covers Previous and Next or the footer), asking the assistant (where the portal has
 * it) and emptying. ⌘I / Ctrl+I focuses it, unless the reader is typing elsewhere or a dialog or menu is open. The widget's
 * launcher stays, as on the portal's other pages: where the bar would reach under it, the bar stops short of it.
 */
/** The widget's launcher, and the loader's mark of one at the window's bottom left (else it's at the right). */
const LAUNCHER = 'body > button[aria-controls="tuti-widget"]';
const ON_LEFT = '[style*="left: 20px"]';

export function AskQuestionBar() {
  const assistant = useDocsAssistant();
  const t = useTranslations("answers");
  const shortcut = useShortcutLabel("I");
  const [question, setQuestion] = useState("");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (field.current && event.key?.toLowerCase() === "i" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && (event.target === field.current || (!typing(event.target) && !somethingOpen()))) {
        event.preventDefault();
        field.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  if (!assistant) {
    return null;
  }
  const send = (event: FormEvent) => {
    event.preventDefault();
    if (question.trim()) {
      // The field, not Send (which goes disabled as the bar empties), is where focus comes back once the assistant closes.
      field.current?.focus();
      assistant.ask(question.trim());
      setQuestion("");
    }
  };
  return (
    <form
      onSubmit={send}
      data-ask-bar
      className="sticky bottom-[calc(1.125rem+env(safe-area-inset-bottom))] z-30 mt-2 flex items-center gap-2 rounded-full border bg-card py-1.5 pr-1.5 pl-5 shadow-[0_10px_32px_-6px_oklch(0_0_0/0.2),0_2px_6px_oklch(0_0_0/0.08)] focus-within:ring-3 focus-within:ring-ring/50 dark:shadow-[0_10px_32px_-4px_oklch(0_0_0/0.75),0_2px_8px_oklch(0_0_0/0.5)]"
    >
      {/* While the bar is on the page: what scrolls into view (a link tabbed to, a match found) stops above it, unless it's
          the bar's own field: held at the window's bottom, inside that padding, it would scroll the page on every key. Where the
          article's column runs within the launcher's reach (its 56px, 20px from the window's edge), the bar ends clear of it
          on the launcher's side: at the right below 69rem beside the tree, at the left only on phones (the tree is there
          from tablet width), and on either side below 80rem without a tree (or in reading mode where it hides the tree: `data-reading-hides`). */}
      <style>{`html:not(:has([data-ask-bar]:focus-within)) { scroll-padding-bottom: calc(5rem + env(safe-area-inset-bottom)); } @media (width < 69rem) { html:has(${LAUNCHER}:not(${ON_LEFT})) [data-ask-bar] { margin-right: 4.25rem; } } @media (width < 48rem) { html:has(${LAUNCHER}${ON_LEFT}) [data-ask-bar] { margin-left: 4.25rem; } } @media (width < 80rem) { html:is([data-docs-reading]:has(aside[data-reading-hides] [data-docs-tree]), :not(:has(aside [data-docs-tree]))):has(${LAUNCHER}:not(${ON_LEFT})) [data-ask-bar] { margin-right: 4.25rem; } html:is([data-docs-reading]:has(aside[data-reading-hides] [data-docs-tree]), :not(:has(aside [data-docs-tree]))):has(${LAUNCHER}${ON_LEFT}) [data-ask-bar] { margin-left: 4.25rem; } }`}</style>
      <input
        ref={field}
        value={question}
        onChange={(event) => setQuestion(event.target.value)}
        maxLength={MAX_QUESTION}
        placeholder={t("askQuestion")}
        aria-label={t("askQuestion")}
        className="h-8 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground sm:text-[0.9375rem]"
      />
      <kbd aria-hidden className="shrink-0 rounded-md border border-b-2 bg-muted px-1.5 font-sans text-xs text-muted-foreground max-md:hidden">
        {shortcut}
      </kbd>
      <button
        type="submit"
        aria-label={t("send")}
        disabled={!question.trim()}
        className="grid size-8 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground transition-opacity outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-40"
      >
        <ArrowUpIcon aria-hidden className="size-4" />
      </button>
    </form>
  );
}

/**
 * "Contact us": the widget's Messages when the project answers them and the widget is on the page (the team's own code may
 * add it), else an email to the support address (or the widget's Messages on a page of their own).
 */
export function ContactUsLink({ support, className, children }: { support: SupportContact; className?: string; children: React.ReactNode }) {
  const at = usePortalHref();
  return (
    <a
      href={support.email ? `mailto:${support.email}` : at("/widget?tab=messages")}
      {...(!support.email && { target: "_blank", rel: "noopener" })}
      onClick={(event) => {
        const widget = (window as { Tuti?: { open: (options: { tab: string }) => void } }).Tuti;
        if (support.messages && widget) {
          event.preventDefault();
          widget.open({ tab: "messages" });
        }
      }}
      className={className}
    >
      {children}
    </a>
  );
}
