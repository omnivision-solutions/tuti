"use client";

import { cn } from "cn";
import { CheckIcon, ChevronDownIcon, LoaderCircleIcon, SkipForwardIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { WaitingNotice } from "@/components/dns-setup";
import { type Can, SetupPicture } from "@/components/setup-pictures";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { Button, buttonVariants } from "@/components/ui/button";
import type { SETUP_STEP_KEYS } from "@/lib/project-uses";

type SetupStepKey = (typeof SETUP_STEP_KEYS)[number];

type Step = { key: SetupStepKey; stage: "see" | "live" | "team"; title: string; description: string; action: string; href: string; done: boolean; skipped: boolean; waiting?: string; inProgress?: boolean };

const STAGES = [
  { key: "see", title: "See it work" },
  { key: "live", title: "Go live" },
  { key: "team", title: "Bring the team" },
] as const;

const settled = (step: Step) => step.done || step.skipped;

/**
 * Home's "Get set up" (server/home.ts's steps): every step in a quiet list by stage, and one step (the next, or one
 * opened from the list) given the room, with a picture of what it gives. On a phone the list is behind "All steps".
 * Once the first stage is done, one line (the next step, its button) that opens it all.
 */
export function SetupSpotlight({
  projectSlug,
  projectName,
  steps,
  quiet,
  can,
  after,
}: {
  projectSlug: string;
  projectName: string;
  steps: Step[];
  /** Another button is the page's primary (Add sample content, Set up your project): the step's button is an outline. */
  quiet: boolean;
  /** What the server and plan can do, so a picture promises nothing they can't. */
  can: Can;
  /** The id of Home's next heading: focus goes there once the last step is skipped and Get set up goes. */
  after: string;
}) {
  // A step in progress (an import running) has nothing for the team to do: the next is the one after it, unless it's the last left.
  const next = steps.find((step) => !settled(step) && !step.inProgress) ?? steps.find((step) => !settled(step))!;
  const [opened, setOpened] = useState<SetupStepKey | null>(null);
  const shown = steps.find((step) => step.key === opened) ?? next;
  const [listOpen, setListOpen] = useState(false);
  const short = steps.filter((step) => step.stage === "see").every(settled);
  const [expanded, setExpanded] = useState(false);
  const count = steps.filter(settled).length;
  const heading = useRef<HTMLHeadingElement>(null);
  // After Skip, or a step picked from the list: the keyboard's focus goes to the step then shown, so it's read out.
  const focusStep = useRef(false);
  useEffect(() => {
    if (focusStep.current) heading.current?.focus();
    focusStep.current = false;
  }, [shown.key]);

  const card = (
    <div className="flex flex-col @min-[44rem]/setup:grid @min-[44rem]/setup:grid-cols-[16rem_1fr]">
      {/* The step: its picture over it until the step has room for both (52rem of the card: beside the 16rem list, the text keeps about 14rem beside the picture), then beside it. */}
      <div className="flex flex-col items-center gap-5 bg-linear-to-b @min-[44rem]/setup:col-start-2 @min-[44rem]/setup:row-start-1 from-soft to-card to-55% px-4 py-5 @min-[52rem]/setup:flex-row @min-[44rem]/setup:gap-7 @min-[44rem]/setup:bg-linear-135 @min-[44rem]/setup:from-card @min-[44rem]/setup:from-45% @min-[44rem]/setup:to-soft @min-[44rem]/setup:to-100% @min-[44rem]/setup:px-8 @min-[44rem]/setup:py-7">
        <div className="flex w-full min-w-0 flex-1 flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            Step {steps.indexOf(shown) + 1} of {steps.length}
          </p>
          <h3 ref={heading} id="setup-step" tabIndex={-1} className="outline-none font-heading text-[1.375rem] leading-tight font-semibold tracking-tight wrap-anywhere @min-[44rem]/setup:text-[1.625rem]">{shown.title}</h3>
          <p className="text-base wrap-anywhere text-muted-foreground">{shown.description}</p>
          {/* Started, and waiting on something outside the app (the support inbox's first email) or under way (an import). */}
          {shown.waiting && !shown.done && <WaitingNotice>{shown.waiting}</WaitingNotice>}
          <div className="mt-2 flex flex-wrap gap-1">
            {!shown.inProgress && <StepLink step={shown} quiet={quiet} describedBy="setup-step" />}
            {!settled(shown) && !shown.inProgress && (
              <SkipButton
                projectSlug={projectSlug}
                step={shown}
                // The next step takes its place; the card stays open (as one line it would hide the focused Skip).
                onSkipped={() => {
                  // The last step left: Get set up goes with the refresh, so focus goes to the next part of Home.
                  if (steps.filter((step) => !settled(step)).length === 1) {
                    document.getElementById(after)?.focus();
                    return;
                  }
                  focusStep.current = true;
                  setOpened(null);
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
                <p id={`setup-stage-${stage.key}`} className="px-2.5 pb-1 text-xs font-semibold text-muted-foreground">
                  {stage.title}
                </p>
                <ul aria-labelledby={`setup-stage-${stage.key}`} className="flex flex-col gap-0.5">
                  {inStage.map((step) => (
                    <li key={step.key}>
                      <button
                        type="button"
                        aria-current={step === shown ? "step" : undefined}
                        onClick={() => {
                          setOpened(step.key);
                          setListOpen(false);
                          // Focus goes to the step it opens: on a phone the list closes over the row, and from 44rem
                          // the step comes before the list, so Tab goes on into its buttons. The step shown already:
                          // no new step to wait for.
                          if (step === shown) heading.current?.focus();
                          else focusStep.current = true;
                        }}
                        className={cn(
                          "flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50",
                          step === shown && "bg-card font-semibold shadow-xs ring-1 ring-border hover:bg-card",
                          settled(step) && step !== shown && "text-muted-foreground",
                        )}
                      >
                        <span aria-hidden className="flex w-4 shrink-0 justify-center">
                          {step.done ? (
                            <CheckIcon className="size-4 text-primary" strokeWidth={2.5} />
                          ) : step.skipped ? (
                            <SkipForwardIcon className="size-3.5" />
                          ) : step.inProgress ? (
                            <LoaderCircleIcon className="size-3.5 animate-spin text-primary motion-reduce:animate-none" />
                          ) : (
                            <span className={cn("rounded-full", step === next ? "size-2 bg-primary" : "size-1.5 bg-border")} />
                          )}
                        </span>
                        <span className="truncate">{step.title}</span>
                        <span className="sr-only">{step.done ? "(done)" : step.skipped ? "(skipped)" : step.inProgress ? "(in progress)" : "(to do)"}</span>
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
    <section aria-label="Get set up" className="@container/setup">
      <h2 className="sr-only">Get set up</h2>
      <div className="overflow-hidden rounded-xl bg-card shadow-xs ring-1 ring-card-edge">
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

/** A step's button: its page, or the portal (another site) in a new tab. */
function StepLink({ step, quiet, describedBy, hidden = false }: { step: Step; quiet: boolean; /** Its step's title: read with it ("Set up", Set up single sign-on). */ describedBy: string; hidden?: boolean }) {
  const className = buttonVariants({ variant: quiet ? "outline" : "default" });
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
