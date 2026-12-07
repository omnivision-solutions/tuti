"use client";

import { useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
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
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { BilledToggle, PlanLineItem } from "@tuti/ui/plan-line";
import { CheckIcon, ChevronDownIcon, EllipsisIcon, ExternalLinkIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { FieldError } from "@/components/ui/field";
import { billedAs, yearlyNote } from "@/lib/plans";
import type { PlanFacts, PricingPlan } from "@/lib/pricing-plans";
import { cn } from "@/lib/utils";

type Plan = PricingPlan & { facts: PlanFacts };
type Interval = "month" | "year";

/** As a card's numbers show: 10k, 100k from ten thousand up, smaller ones in full (1,000); "Unlimited" for no limit. */
const compact = (value: number | null) => (value === null ? "Unlimited" : value >= 10_000 ? `${(value / 1000).toLocaleString("en")}k` : value.toLocaleString("en"));

/** "a, b and c". */
const list = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : (items[0] ?? ""));

/** A plan's yes/no lines, as its card lists what it adds to the one before (the pricing page's cards). */
const yesNo = (facts: PlanFacts): [string, boolean][] => [
  ["Your own domain", facts.features.customDomain],
  ["Subpath on your domain", facts.features.sitePath],
  ["Private help center", facts.features.privatePortal],
  ["Tuti AI answers", facts.aiAnswers],
  ["Code changes", facts.features.codeChanges],
  ["Fine-tune Code changes", facts.features.aiTuning],
  ["Email from your domain", facts.features.emailDomain],
  ...facts.extras.map((extra): [string, boolean] => [extra, true]),
];

type PickerProps = { projectSlug: string; plans: Plan[]; current: string; trial?: boolean; pricingPage: string | null };

/** Whether the page's address ends in "#plans", followed as it changes; `linked` notes that a link on this page put it there. */
function usePlansHash(linked: { current: boolean }) {
  return useSyncExternalStore(
    (changed) => {
      const follow = () => {
        linked.current = window.location.hash === "#plans";
        if (linked.current) {
          // A link's hash is news to Next's router, whose next refresh would put back the address it knows (without
          // it): told here (replaceState without a state of its own, which Next follows), so it keeps it.
          window.history.replaceState(null, "", window.location.href);
        }
        changed();
      };
      window.addEventListener("hashchange", follow);
      return () => window.removeEventListener("hashchange", follow);
    },
    () => window.location.hash === "#plans",
    () => false,
  );
}

/**
 * Settings → Billing on the default plan: "Upgrade", which opens the plans to buy (PlanPicker) in a dialog. So does the
 * page's "#plans" address ("Choose a plan" beside the add-on, or an address ending in it), and Back from it closes them.
 * Closed, the address loses it, so the same link opens the plans again: by going back where a link on this page added
 * it (no second entry for Back to stop at), else in place (Back would leave the page).
 */
export function UpgradePlans(props: PickerProps) {
  const [pressed, setPressed] = useState(false);
  const linked = useRef(false);
  const hashed = usePlansHash(linked);
  const open = pressed || hashed;
  const change = (next: boolean) => {
    setPressed(next);
    if (!next && hashed) {
      if (linked.current) {
        window.history.back();
      } else {
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
        // Replacing the address tells no one: the hash is read again.
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      }
    }
  };
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogTrigger render={<Button type="button" data-plans-control />}>Upgrade</DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Choose a plan</DialogTitle>
          <DialogDescription>Plans are per project: readers are always unlimited.</DialogDescription>
        </DialogHeader>
        <div className="@container/settings">
          <PlanPicker {...props} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The plans to buy from the default plan: the billing file's plans side by side (this project's among them), as the
 * pricing page's cards show them (its price, three numbers, what it adds to the plan before), monthly or yearly, and
 * (`pricingPage`, on Tuti's cloud) a link to that page for every feature. Upgrade goes to Stripe's payment page; the featured plan's is the page's one
 * primary button. During a free trial (`trial`), the default plan is the one after it.
 */
export function PlanPicker({ projectSlug, plans, current, trial = false, pricingPage }: PickerProps) {
  const [interval, setBilled] = useState<Interval>("month");
  const { upgrade, pending, error } = useUpgrade(projectSlug);
  const credits = plans.some(({ facts }) => facts.credits !== null || facts.startCredits !== null);
  return (
    <div id="plans" className="flex flex-col gap-4">
      <BilledToggle value={interval} onChange={setBilled} yearlyNote={yearlyNote(plans.flatMap(({ price }) => (price ? [price] : []))) ?? undefined} />
      <ul className="grid gap-4 @2xl/settings:grid-cols-3">
        {plans.map((plan, index) => {
          const previous = plans[index - 1];
          const { facts } = plan;
          const more = previous ? yesNo(facts).filter(([text, has]) => has && !yesNo(previous.facts).some(([other, had]) => other === text && had)) : [];
          const yours = plan.key === current;
          // As picked, or the other way where it's sold only that way (its card says which).
          const billed = billedAs(plan.price, interval);
          const perMonth = billed && plan.price![billed];
          return (
            <li key={plan.key} className={cn("flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-xs", plan.featured && "border-primary ring-1 ring-primary")}>
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-heading text-lg font-bold tracking-tight">{plan.name}</h3>
                {yours ? (
                  <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground">{trial ? "After your trial" : "Your plan"}</span>
                ) : (
                  plan.featured && <span className="rounded-full bg-soft px-2 py-0.5 text-xs font-semibold text-soft-foreground">Most popular</span>
                )}
              </div>
              <div>
                <p className="flex items-baseline gap-1.5">
                  <span className="font-heading text-[32px] leading-none font-extrabold tracking-tight">{plan.byQuote ? "By quote" : `$${perMonth ?? 0}`}</span>
                  {!plan.byQuote && <span className="text-sm text-muted-foreground">{plan.price ? "a month" : "forever"}</span>}
                </p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {billed === "year"
                    ? `$${(plan.price!.year! * 12).toLocaleString("en")} billed yearly`
                    : billed
                      ? "Billed monthly"
                      : plan.byQuote
                        ? "Priced for your team"
                        : "No card needed"}
                </p>
              </div>
              {/* The plan's numbers, a line each (the pricing page's strip of three, narrower here). */}
              <dl className="flex flex-col gap-1 rounded-lg bg-muted px-2.5 py-2.5 text-[13px]">
                {[
                  ...(credits
                    ? [[facts.credits === null && facts.startCredits !== null ? "credits to start" : "credits a month", plan.byQuote ? "By quote" : compact(facts.credits ?? facts.startCredits ?? 0)]]
                    : []),
                  ["feedback boards", compact(facts.boards)],
                  ["emails a month", compact(facts.emails)],
                ].map(([label, value]) => (
                  <div key={label} className="flex flex-wrap gap-x-1.5">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="order-first font-heading font-bold tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
              <div className="flex flex-1 flex-col gap-1.5 text-sm">
                {previous ? (
                  more.length > 0 && (
                    <>
                      <p className="font-semibold">Everything in {previous.name}, plus</p>
                      <ul className="flex flex-col gap-1.5">
                        {more.map(([text]) => (
                          <li key={text} className="flex gap-2">
                            <CheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" strokeWidth={2.5} /> {text}
                          </li>
                        ))}
                      </ul>
                    </>
                  )
                ) : (
                  <>
                    <p className="font-semibold">{facts.features.codeChanges ? "The whole product" : "Includes"}</p>
                    <p className="text-muted-foreground">
                      {list(["Help center", "inbox", "feedback", ...(facts.features.codeChanges ? ["Tuti AI", "Code changes"] : facts.aiAnswers ? ["Tuti AI answers"] : [])])}
                    </p>
                  </>
                )}
              </div>
              {!yours && plan.byQuote && (
                <a href={plan.cta.href} className={buttonVariants({ variant: plan.featured ? "default" : "outline" })}>
                  {plan.cta.label}
                </a>
              )}
              {!yours && billed && (
                <Button type="button" variant={plan.featured ? "default" : "outline"} disabled={pending} focusableWhenDisabled onClick={() => upgrade(plan.key!, billed)}>
                  Upgrade to {plan.name}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {error && <FieldError>{error}</FieldError>}
      {pricingPage ? (
        <a href={pricingPage} target="_blank" rel="noopener" className="flex items-center gap-1.5 self-start text-sm font-medium text-primary hover:underline">
          Compare all features
          <ExternalLinkIcon aria-hidden className="size-3.5" />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      ) : (
        // No pricing page to link (a server other than Tuti's cloud): every line of each plan here, opened on demand.
        <details className="group">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-primary [&::-webkit-details-marker]:hidden">
            Compare all features
            <ChevronDownIcon aria-hidden className="size-3.5 transition-transform group-open:rotate-180" />
          </summary>
          <div className="mt-3 grid gap-4 @2xl/settings:grid-cols-3">
            {plans.map((plan) => (
              <div key={plan.key} className="flex flex-col gap-1.5 text-sm">
                <h4 className="font-semibold">{plan.name}</h4>
                <ul className="flex flex-col gap-1.5">
                  {plan.highlights.map((line) => (
                    <PlanLineItem key={line.text} line={line} />
                  ))}
                  {plan.intro && <li className="text-muted-foreground">{plan.intro}</li>}
                  {plan.features.map((line) => (
                    <PlanLineItem key={line.text} line={line} />
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

/** Starting a plan: Stripe's payment page, or why it can't. */
function useUpgrade(projectSlug: string) {
  const trpc = useTRPCClient();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const upgrade = (plan: string, interval: "month" | "year") =>
    startTransition(async () => {
      setError(undefined);
      try {
        window.location.assign((await trpc.plan.subscribe.mutate({ project: projectSlug, plan, interval })).url);
      } catch (failed) {
        setError(errorMessage(failed, "We couldn't open Stripe. Try again."));
      }
    });
  return { upgrade, pending, error };
}

/** "Manage plan": Stripe's customer portal (change or cancel the plan, the card, invoices). */
export function ManagePlan({ projectSlug }: { projectSlug: string }) {
  const trpc = useTRPCClient();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const manage = () =>
    startTransition(async () => {
      setError(undefined);
      try {
        window.location.assign((await trpc.plan.manage.mutate({ project: projectSlug })).url);
      } catch (failed) {
        setError(errorMessage(failed, "We couldn't open Stripe. Try again."));
      }
    });
  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button type="button" variant="outline" disabled={pending} focusableWhenDisabled onClick={manage}>
          {pending ? "Opening Stripe…" : "Manage plan"}
        </Button>
      </div>
      {error && <FieldError>{error}</FieldError>}
    </div>
  );
}

/**
 * A plan license's project (Billing): "Unassign license", back on its own plan; its holder, or the project's owners and
 * admins. While the license gives its plan (`active`), it asks first: only its holder can assign it again. `menu`: behind
 * "⋯" (the plan's row, where it's rarely wanted), not a button of its own.
 */
export function UnassignLicense({ projectSlug, licenseId, active, badge = false, menu = false }: { projectSlug: string; licenseId: string; active: boolean; badge?: boolean; menu?: boolean }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [asking, setAsking] = useState(false);
  const done = useRef(false);
  // Done, Upgrade takes this button's place: the keyboard's place moves to it, or to the line saying plans can't be
  // bought here.
  useEffect(
    () => () => {
      if (done.current) {
        requestAnimationFrame(() => (document.querySelector<HTMLElement>("[data-plans-control]") ?? document.getElementById("plans-unavailable"))?.focus());
      }
    },
    [],
  );
  const unassign = () =>
    startTransition(async () => {
      try {
        await trpc.planLicenses.unassign.mutate({ project: projectSlug, licenseId });
      } catch (failed) {
        toast.error(errorMessage(failed, "We couldn't unassign the license. Try again."));
        return;
      }
      done.current = true;
      toast.success("License unassigned");
      router.refresh();
    });
  // Deactivated, it gives no plan: unassigning asks only when the project's add-on would stop with it.
  if (!active && !badge) {
    return (
      <div>
        <Button type="button" variant="outline" disabled={pending} focusableWhenDisabled onClick={unassign}>
          {pending ? "Unassigning…" : "Unassign license"}
        </Button>
      </div>
    );
  }
  return (
    <AlertDialog open={asking} onOpenChange={setAsking}>
      {menu ? (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-sm" aria-label="License options" disabled={pending} focusableWhenDisabled />}>
            <EllipsisIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto min-w-36">
            <DropdownMenuItem onClick={() => setAsking(true)}>Unassign license</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <AlertDialogTrigger render={<Button type="button" variant="outline" className="self-start" disabled={pending} focusableWhenDisabled />}>
          {pending ? "Unassigning…" : "Unassign license"}
        </AlertDialogTrigger>
      )}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Unassign this license?</AlertDialogTitle>
          <AlertDialogDescription>
            {active && <>This project loses the license&apos;s plan until the license&apos;s holder assigns it again. </>}
            {badge && <>Its &quot;Powered by tuti&quot; add-on stops now, and what&apos;s left of the month or year isn&apos;t refunded.</>}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={pending} focusableWhenDisabled onClick={unassign}>
            {pending ? "Unassigning…" : "Unassign license"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The "Powered by tuti" add-on on a paid plan: "Hide the badge" (after saying what it costs), or "Show the badge again". */
/** `licensed`: a plan license's project, which buys the add-on on its own, billed each month or year. */
export function BadgeAddOn({ projectSlug, on, perMonth, licensed }: { projectSlug: string; on: boolean; perMonth: number; licensed?: "monthly" | "yearly" }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // Shown again, the offer to hide it takes the button's place: the keyboard's place moves to it.
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current && !on) {
      moved.current = false;
      document.querySelector<HTMLElement>("[data-badge-control]")?.focus();
    }
  }, [on]);
  const change = (hide: boolean) =>
    startTransition(async () => {
      let url: string | undefined;
      try {
        ({ url } = await trpc.plan.badge.mutate({ project: projectSlug, on: hide }));
      } catch (failed) {
        toast.error(errorMessage(failed, "We couldn't change the add-on. Try again."));
        return;
      }
      if (url) {
        // A licensed project's add-on is paid on Stripe's page.
        window.location.assign(url);
      } else {
        moved.current = !hide;
        toast.success(hide ? '"Powered by tuti" is hidden' : '"Powered by tuti" is back on your portal');
        router.refresh();
      }
    });
  if (on && licensed) {
    // Its own subscription is cancelled at once, with no refund: asked first.
    // Keyed apart from the offer below, so the open dialog closes once the badge is back instead of turning into it.
    return (
      <AlertDialog key="show">
        <AlertDialogTrigger render={<Button type="button" variant="outline" disabled={pending} focusableWhenDisabled />}>
          Show the badge again
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Show &quot;Powered by tuti&quot; again?</AlertDialogTitle>
            <AlertDialogDescription>The add-on stops now. What&apos;s left of the month or year you paid for isn&apos;t refunded.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={pending} focusableWhenDisabled onClick={() => change(false)}>
              {pending ? "Showing the badge…" : "Show the badge again"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }
  if (on) {
    return (
      <div>
        <Button type="button" variant="outline" disabled={pending} focusableWhenDisabled onClick={() => change(false)}>
          Show the badge again
        </Button>
      </div>
    );
  }
  return (
    <AlertDialog key="hide">
      <AlertDialogTrigger render={<Button type="button" variant="outline" data-badge-control disabled={pending} focusableWhenDisabled />}>Hide the badge</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Hide &quot;Powered by tuti&quot;?</AlertDialogTitle>
          <AlertDialogDescription>
            {licensed
              ? `$${perMonth} a month, billed ${licensed} on its own until you show the badge again or the license is unassigned. You pay on Stripe's page next.`
              : `$${perMonth} a month is added to this project's plan. You pay for the rest of this billing period now, with the card on the plan.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={pending} focusableWhenDisabled onClick={() => change(true)}>
            {pending ? (licensed ? "Opening Stripe…" : "Hiding the badge…") : "Hide the badge"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
