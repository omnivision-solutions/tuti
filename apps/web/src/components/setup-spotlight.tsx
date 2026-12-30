"use client";

import { cn } from "cn";
import { ArrowRightIcon, ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import Link from "@/components/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { WaitingNotice } from "@/components/dns-setup";
import { type Can, SetupPicture } from "@/components/setup-pictures";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { Button, buttonVariants } from "@/components/ui/button";
import type { SETUP_STEP_KEYS } from "@/lib/project-uses";

type SetupStepKey = (typeof SETUP_STEP_KEYS)[number];

type Step = { key: SetupStepKey; stage: "see" | "live"; title: string; description: string; action: string; href: string; done: boolean; skipped: boolean; waiting?: string; inProgress?: boolean; failed?: boolean };

/** The two sections' titles (shown in capitals). */
const STAGES = [
  { key: "see", title: "Make it yours" },
  { key: "live", title: "Launch" },
] as const;

const settled = (step: Step) => step.done || step.skipped;

/** What a step's circle shows, and its word for screen readers. An import that stopped is still to do. */
type Mark = "done" | "progress" | "skipped" | "stopped" | "next" | "todo";
const WORDS: Record<Mark, string> = { done: "(done)", progress: "(in progress)", skipped: "(skipped)", stopped: "(stopped)", next: "(to do)", todo: "(to do)" };

/**
 * Home's "Get set up" (server/home.ts's steps): a title bar saying how far along, every step in a quiet list by stage
 * (a circle for each one's state), and one step (the next, or one opened from the list) given the room, with a picture
 * of what it gives. On a phone the list is behind "All steps". Once the first stage is done, one line (the next step,
 * its button) that opens it all.
 */
export function SetupSpotlight({
  projectSlug,
  projectName,
  steps,
  quiet,
  can,
  focusOnOpen = false,
}: {
  projectSlug: string;
  projectName: string;
  steps: Step[];
  /** Another button is the page's primary (Add sample content, Set up your project): the step's button is an outline. */
  quiet: boolean;
  /** What the server and plan can do, so a picture promises nothing they can't. */
  can: Can;
  /** Opened from a link (Home's View steps): its title takes the focus, and so comes into view. */
  focusOnOpen?: boolean;
}) {
  const section = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusOnOpen) title.current?.focus();
    // Once, as it opens: a refresh (Skip) keeps the focus where it is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A step in progress (an import running) has nothing for the team to do: the next is the one after it, unless it's the last left.
  const next = steps.find((step) => !settled(step) && !step.inProgress) ?? steps.find((step) => !settled(step))!;
  const [opened, setOpened] = useState<SetupStepKey | null>(null);
  const shown = steps.find((step) => step.key === opened) ?? next;
  const [listOpen, setListOpen] = useState(false);
  const short = steps.filter((step) => step.stage === "see").every(settled);
  const [expanded, setExpanded] = useState(false);
  const count = steps.filter(settled).length;
  const mark = (step: Step): Mark => (step.done ? "done" : step.inProgress ? "progress" : step.skipped ? "skipped" : step.failed ? "stopped" : step === next ? "next" : "todo");
  const running = steps.find((step) => mark(step) === "progress");
  const heading = useRef<HTMLHeadingElement>(null);
  // After Skip, or a step picked from the list: the keyboard's focus goes to the step then shown, so it's read out.
  const focusStep = useRef(false);
  useEffect(() => {
    if (focusStep.current) heading.current?.focus();
    focusStep.current = false;
  }, [shown.key]);
  // Shown in place of the one it's on: after Skip or Next step, the next one; from the list or the phone's import row, that one.
  const show = (key: SetupStepKey | null) => {
    setOpened(key);
    focusStep.current = true;
  };

  const card = (
    <div className="flex flex-col @min-[44rem]/setup:grid @min-[44rem]/setup:grid-cols-[16rem_1fr]">
      {/* The step: its picture over it until the step has room for both (52rem of the card: beside the 16rem list, the text keeps about 14rem beside the picture), then beside it. */}
      <div className="flex flex-col items-center gap-5 bg-linear-to-b @min-[44rem]/setup:col-start-2 @min-[44rem]/setup:row-start-1 from-soft to-card to-55% px-4 py-5 @min-[52rem]/setup:flex-row @min-[44rem]/setup:gap-7 @min-[44rem]/setup:bg-linear-135 @min-[44rem]/setup:from-card @min-[44rem]/setup:from-45% @min-[44rem]/setup:to-soft @min-[44rem]/setup:to-100% @min-[44rem]/setup:px-8 @min-[44rem]/setup:py-7">
        <div className="flex w-full min-w-0 flex-1 flex-col gap-2">
          {/* Over the title: the import's state, "Next up", or (a step opened from the list) its section. */}
          {mark(shown) === "progress" ? (
            <p className="flex items-center gap-1.5 text-xs font-semibold text-soft-foreground">
              <StepMark mark="progress" className="size-[15px]" />
              In progress
            </p>
          ) : mark(shown) === "stopped" ? (
            <p className="flex items-center gap-1.5 text-xs font-semibold text-destructive-foreground">
              <StepMark mark="stopped" className="size-[15px]" />
              Import stopped
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">{shown === next ? "Next up" : STAGES.find((stage) => stage.key === shown.stage)!.title}</p>
          )}
          <h3 ref={heading} id="setup-step" tabIndex={-1} className="outline-none font-heading text-[1.375rem] leading-tight font-semibold tracking-tight wrap-anywhere @min-[44rem]/setup:text-[1.625rem]">{shown.title}</h3>
          <p className="text-base wrap-anywhere text-muted-foreground">{shown.description}</p>
          {/* Started, and waiting on something outside the app (the support inbox's first email). */}
          {shown.waiting && !shown.done && <WaitingNotice>{shown.waiting}</WaitingNotice>}
          <div className="mt-2 flex flex-wrap gap-1">
            {/* An import under way: nothing to do on it but watch it (Settings → Import & export), or go on to the next step (none when it's the last left). */}
            {shown.inProgress ? (
              <>
                <Link href={shown.href} className={buttonVariants({ variant: "outline" })} aria-describedby="setup-step">
                  View progress
                </Link>
                {next !== shown && (
                  <Button variant="ghost" className="text-muted-foreground" onClick={() => show(null)}>
                    Next step
                    <ArrowRightIcon aria-hidden data-icon="inline-end" />
                  </Button>
                )}
              </>
            ) : (
              <StepLink step={shown} quiet={quiet} describedBy="setup-step" />
            )}
            {!settled(shown) && !shown.inProgress && (
              <SkipButton
                projectSlug={projectSlug}
                step={shown}
                // The next step takes its place; the card stays open (as one line it would hide the focused Skip).
                onSkipped={() => {
                  // The last step left: Get set up goes with the refresh, so focus goes to the first of Home's headings that takes it
                  // (a notice's, a lane's), else to the page's title, which stays.
                  if (steps.filter((step) => !settled(step)).length === 1) {
                    const pane = section.current?.closest<HTMLElement>('[data-slot="pane"]');
                    const heading = [...(pane?.querySelectorAll<HTMLElement>("h2[tabindex]") ?? [])].find((h2) => !section.current?.contains(h2)) ?? pane?.querySelector<HTMLElement>("h1");
                    if (heading) {
                      heading.tabIndex = -1;
                      heading.focus();
                    }
                    return;
                  }
                  show(null);
                  setExpanded(true);
                }}
              />
            )}
          </div>
        </div>
        <div className="-order-1 shrink-0 @min-[52rem]/setup:order-none">
          <SetupPicture step={shown.key} projectName={projectName} can={can} />
        </div>
      </div>
      {/* On a phone, an import under way that isn't the step shown: one row that opens it. */}
      {running && running !== shown && (
        <button type="button" onClick={() => show(running.key)} className="flex items-center gap-2.5 border-t px-4 py-2.5 text-left text-sm font-semibold outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset @min-[44rem]/setup:hidden">
          <StepMark mark="progress" />
          <span className="min-w-0 flex-1">Importing your data</span>
          <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </button>
      )}
      {/* On a phone: a dot a step, by stage (done ones faded, the one shown wide), and the list behind All steps. */}
      <div className="flex items-center gap-2.5 border-t px-4 py-3 @min-[44rem]/setup:hidden">
        <div aria-hidden className="flex flex-1 flex-wrap gap-2">
          {STAGES.map((stage) => (
            <span key={stage.key} className="flex gap-1 empty:hidden">
              {steps
                .filter((step) => step.stage === stage.key)
                .map((step) => (
                  <span key={step.key} data-dot className={cn("h-2 rounded-full", step === shown ? "w-4 bg-primary" : "w-2", step !== shown && (settled(step) ? "bg-primary/45" : step.inProgress ? "ring-1 ring-primary/60 ring-inset" : "bg-muted"))} />
                ))}
            </span>
          ))}
        </div>
        <Button variant="ghost" size="sm" aria-expanded={listOpen} aria-controls="setup-steps" onClick={() => setListOpen(!listOpen)} className="text-muted-foreground aria-expanded:bg-transparent">
          All steps
          <ChevronDownIcon aria-hidden data-icon="inline-end" className={cn("transition-transform", listOpen && "rotate-180")} />
        </Button>
      </div>
      {/* The list: on a phone after All steps, which opens it (so it's next in the reading and Tab order); from 44rem the grid's first column. */}
      <div
        id="setup-steps"
        className={cn(
          "flex-col gap-3 border-t bg-muted/60 p-2.5 @min-[44rem]/setup:col-start-1 @min-[44rem]/setup:row-start-1 @min-[44rem]/setup:flex @min-[44rem]/setup:border-t-0 @min-[44rem]/setup:border-r @min-[44rem]/setup:py-4",
          listOpen ? "flex" : "hidden",
        )}
      >
        {STAGES.map((stage) => {
          const inStage = steps.filter((step) => step.stage === stage.key);
          return (
            inStage.length > 0 && (
              <div key={stage.key} className="flex flex-col gap-0.5">
                <p className="flex items-baseline gap-2 px-2.5 pb-1 group-label">
                  <span id={`setup-stage-${stage.key}`} className="flex-1">
                    {stage.title}
                  </span>
                  <span className="font-normal tracking-normal">
                    {inStage.filter((step) => step.done).length}/{inStage.length}
                  </span>
                </p>
                <ul aria-labelledby={`setup-stage-${stage.key}`} className="flex flex-col gap-0.5">
                  {inStage.map((step) => (
                    <li key={step.key}>
                      <button
                        type="button"
                        aria-current={step === shown ? "step" : undefined}
                        onClick={() => {
                          setListOpen(false);
                          // Focus goes to the step it opens: on a phone the list closes over the row, and from 44rem
                          // the step comes before the list, so Tab goes on into its buttons. The step shown already:
                          // no new step to wait for.
                          if (step === shown) heading.current?.focus();
                          else show(step.key);
                        }}
                        className={cn(
                          "flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50",
                          step === shown && "bg-card font-semibold shadow-xs ring-1 ring-border hover:bg-card",
                          (mark(step) === "done" || mark(step) === "skipped") && step !== shown && "text-muted-foreground",
                        )}
                      >
                        <StepMark mark={mark(step)} />
                        <span className="min-w-0 flex-1 truncate">{step.title}</span>
                        <span className="sr-only">{WORDS[mark(step)]}</span>
                        {/* Said by the word before it. */}
                        {mark(step) === "skipped" && <span aria-hidden className="text-xs font-normal text-muted-foreground">Skipped</span>}
                        {mark(step) === "stopped" && <span aria-hidden className="text-xs font-normal text-destructive-foreground">Stopped</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )
          );
        })}
      </div>
    </div>
  );

  return (
    <section ref={section} aria-label="Get set up" className="@container/setup">
      <div className="overflow-hidden rounded-xl bg-card shadow-xs ring-1 ring-card-edge">
        {short ? (
          <h2 ref={title} tabIndex={-1} className="sr-only">
            Get set up
          </h2>
        ) : (
          // The card's title bar: how many steps are done, and a bar in two parts, a stage each, as wide as its share of the steps.
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-3 @min-[44rem]/setup:px-5">
            <h2 ref={title} tabIndex={-1} className="flex-1 font-heading text-base font-semibold whitespace-nowrap outline-none">
              Get set up
            </h2>
            <p className="text-xs whitespace-nowrap text-muted-foreground">
              {steps.filter((step) => step.done).length} of {steps.length} done
            </p>
            {/* The bar gives up its width first: the title and the count stay whole on a narrow phone. */}
            <div aria-hidden className="flex max-w-18 min-w-8 flex-1 gap-[3px] @min-[44rem]/setup:max-w-30">
              {STAGES.map((stage) => {
                const inStage = steps.filter((step) => step.stage === stage.key);
                return (
                  inStage.length > 0 && (
                    <span key={stage.key} style={{ flexGrow: inStage.length }} className="h-1.5 basis-0 overflow-hidden rounded-full bg-muted">
                      <span style={{ width: `${(100 * inStage.filter((step) => step.done).length) / inStage.length}%` }} className="block h-full rounded-full bg-primary" />
                    </span>
                  )
                );
              })}
            </div>
          </div>
        )}
        {short && (
          // The first stage done: one line, the next step and its button, opening the rest.
          <div className={cn("flex flex-wrap items-center gap-x-3.5 gap-y-2 py-2.5 pr-2.5 pl-3.5 @min-[44rem]/setup:flex-nowrap", expanded && "border-b")}>
            <Ring value={count} max={steps.length} />
            <div className="min-w-0 flex-1 basis-[calc(100%-4.5rem)] @min-[44rem]/setup:basis-auto">
              <p id="setup-next" className="text-[0.9375rem] font-semibold">
                {next.title}
              </p>
              <p className="text-sm wrap-anywhere text-muted-foreground">{next.description}</p>
            </div>
            <div className="ml-15.5 flex flex-1 items-center justify-between gap-1 @min-[44rem]/setup:ml-0 @min-[44rem]/setup:flex-none">
              <StepLink step={next} quiet={quiet} describedBy="setup-next" hidden={expanded} />
              <Button variant="ghost" size="icon" aria-label="Get set up" aria-expanded={expanded} aria-controls="setup-card" onClick={() => setExpanded(!expanded)} className="ml-auto text-muted-foreground aria-expanded:bg-transparent aria-expanded:text-muted-foreground hover:aria-expanded:bg-muted">
                <ChevronDownIcon aria-hidden className={cn("size-[18px] transition-transform", expanded && "rotate-180")} />
              </Button>
            </div>
          </div>
        )}
        <div id="setup-card" hidden={short && !expanded}>
          {card}
        </div>
      </div>
    </section>
  );
}

/** A step's button (Get set up's, and Home's setup lane and header): its page, or the portal (another site) in a new tab. */
export function StepLink({
  step,
  quiet,
  describedBy,
  hidden = false,
  size,
}: {
  step: Pick<Step, "href" | "action">;
  quiet: boolean;
  /** Its step's title: read with it ("Set up", Set up single sign-on). */
  describedBy?: string;
  hidden?: boolean;
  size?: "sm";
}) {
  const className = buttonVariants({ variant: quiet ? "outline" : "default", size });
  if (step.href.startsWith("/")) {
    return (
      <Link href={step.href} className={className} aria-describedby={describedBy} hidden={hidden}>
        {step.action}
      </Link>
    );
  }
  return (
    <a href={step.href} target="_blank" rel="noopener noreferrer" className={className} aria-describedby={describedBy} hidden={hidden}>
      {step.action}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

function SkipButton({ projectSlug, step, onSkipped }: { projectSlug: string; step: Step; onSkipped: () => void }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant="ghost"
      className="text-muted-foreground"
      aria-describedby="setup-step"
      disabled={pending}
      focusableWhenDisabled
      onClick={() =>
        startTransition(async () => {
          try {
            await trpc.project.update.mutate({ project: projectSlug, skipSetupStep: step.key });
          } catch (error) {
            toast.error(errorMessage(error));
            return;
          }
          // With the list's mark, in one render.
          startTransition(() => {
            onSkipped();
            router.refresh();
          });
        })
      }
    >
      Skip
    </Button>
  );
}

/** A step's circle (18px in the list): filled for done, skipped and stopped, a ring for the rest; the one in progress turns. */
function StepMark({ mark, className }: { mark: Mark; className?: string }) {
  const glyph = { done: "m7.8 12.4 2.8 2.8 5.6-5.9", skipped: "M8 12h8", stopped: "M12 7v5.5M12 16.6h.01" };
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" className={cn("size-[18px] shrink-0", mark === "progress" && "animate-spin motion-reduce:animate-none", className)}>
      {mark === "done" || mark === "skipped" || mark === "stopped" ? (
        <>
          <circle cx="12" cy="12" r="10.5" className={mark === "done" ? "fill-primary" : mark === "skipped" ? "fill-muted-foreground/50" : "fill-destructive"} />
          <path d={glyph[mark]} strokeWidth="2.6" className={mark === "done" ? "stroke-primary-foreground" : "stroke-card"} />
        </>
      ) : (
        <>
          <circle cx="12" cy="12" r="9.5" strokeWidth={mark === "todo" ? 2 : 2.5} className={mark === "next" ? "stroke-primary" : "stroke-muted-foreground/30"} />
          {mark === "next" && <circle cx="12" cy="12" r="4.5" className="fill-primary" />}
          {mark === "progress" && <path d="M12 2.5a9.5 9.5 0 0 1 9.5 9.5" strokeWidth="2.5" className="stroke-primary" />}
        </>
      )}
    </svg>
  );
}

/** How many steps are done or skipped, as a ring with the count in it. */
function Ring({ value, max }: { value: number; max: number }) {
  const r = 18;
  const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 40 40" className="size-12 shrink-0" role="progressbar" aria-label="Steps done" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}>
      <circle cx="20" cy="20" r={r} fill="none" strokeWidth="4" className="stroke-muted" />
      <circle cx="20" cy="20" r={r} fill="none" strokeWidth="4" strokeLinecap="round" strokeDasharray={`${(c * value) / max} ${c}`} transform="rotate(-90 20 20)" className="stroke-primary" />
      <text x="50%" y="53%" dominantBaseline="middle" textAnchor="middle" fontSize={11} className="fill-foreground font-semibold">
        {value}/{max}
      </text>
    </svg>
  );
}
