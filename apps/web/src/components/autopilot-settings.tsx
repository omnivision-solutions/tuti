"use client";

import { cn } from "cn";
import { ChevronRightIcon, PlusIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useOptimistic, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { useCustomizeForm } from "@/components/customize-shell";
import { SettingBlock, SettingRow } from "@/components/settings-card";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { UpgradeDialog } from "@/components/upgrade-dialog";
import type { UpgradePrompt } from "@/lib/upgrade-prompt";
import { errorMessage, refusalOr, useInOrder, useTRPCClient } from "@/components/trpc";
import { TRPCClientError } from "@trpc/client";

export type AutopilotSwitchValues = Record<(typeof SWITCHES)[number][0], boolean>;

export type AutopilotSettingsValues = {
  minSure: number;
  maxReach: number;
  maxViews: number;
  holdHours: number;
};

/** Each switch's name and label. One has a hint: what it sends can't be taken back. */
const SWITCHES = [
  ["drafts", "Write drafts", undefined],
  ["articleEdits", "Publish article edits", undefined],
  ["progress", "Post progress updates", undefined],
  ["complete", "Complete posts", "Emails the people who asked."],
] as const;

const CHECKS_DOES = "Reviews every article edit and double-checks new articles. Off, edits written from then on wait for your team.";

/** A refused Autopilot save's message: a refusal says it's the owners' (as Settings → Code changes always has); otherwise the server's, or `otherwise`. */
export function autopilotError(error: unknown, otherwise?: string) {
  return error instanceof TRPCClientError && (error.data as { httpStatus?: number } | undefined)?.httpStatus === 403
    ? "Only project owners can change Autopilot's settings"
    : errorMessage(error, otherwise);
}

/**
 * Settings → Code changes → Checks (owners and admins, like the AI model above it): off saves "off" as the role's model,
 * on clears it, so the level's model (or Custom's) checks again. What's shown is what the page read once it's saved,
 * the same the AI model setting shows, so the two can't disagree. It says what it does (docs/plan.md, E5) and what off
 * means, with a review's price when known (`price`).
 */
export function AutopilotChecksSwitch({ projectSlug, on, price }: { projectSlug: string; on: boolean; price: string | null }) {
  const [, startTransition] = useTransition();
  const trpc = useTRPCClient();
  const router = useRouter();
  // The page's queue, which the AI model setting above saves through too: a Checks model typed there, then this switch,
  // land in that order.
  const inOrder = useInOrder();
  const [checked, setChecked] = useOptimistic(on);
  const ref = useRef<HTMLInputElement>(null);
  const was = useRef(on);
  // "off" typed in Custom's Checks box switches Checks off from there, and the box goes (its row says Off), taking
  // keyboard focus with it: focus comes here, to what switches Checks on again.
  useEffect(() => {
    if (was.current && !on && document.activeElement === document.body) {
      ref.current?.focus();
    }
    was.current = on;
  }, [on]);
  return (
    <SettingRow
      label="Check its own edits"
      htmlFor="autopilot-checks"
      inline
      info={CHECKS_DOES}
      // What it does is behind the ⓘ, and still read out with the switch; a review's price stays in sight.
      description={
        <>
          <span className="sr-only">{CHECKS_DOES} </span>
          {price}
        </>
      }
    >
      <Switch
        ref={ref}
        id="autopilot-checks"
        aria-describedby="autopilot-checks-description"
        checked={checked}
        // Not disabled while saving, which would drop keyboard focus: saves run one at a time, in order (useInOrder).
        onChange={(event) => {
          const next = event.currentTarget.checked;
          startTransition(async () => {
            setChecked(next);
            const result = await inOrder(() => trpc.aiModels.update.mutate({ project: projectSlug, code_changes_check: next ? "" : "off" })).then(
              () => ({ error: undefined }),
              (error: unknown) => ({ error: error instanceof TRPCClientError && error.shape ? error.message : "Couldn't save. Try again." }),
            );
            if (result.error) {
              toast.error(result.error);
            } else {
              toast.success(`Checks: ${next ? "on" : "off"}`);
              // What's shown is what the page read (the AI model setting's too).
              router.refresh();
            }
          });
        }}
      />
    </SettingRow>
  );
}

/**
 * Settings → Code changes' way to Advanced tuning, a row of its card. `upgrade`: the plan doesn't include tuning, so the
 * row looks the same, says which plan it needs to a screen reader, and opens the upgrade prompt instead of the page.
 */
export function AdvancedTuningLink({ href, upgrade }: { href: string; upgrade: UpgradePrompt | null }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const row = "flex w-full items-center gap-3 px-4 py-3.5 text-left font-medium outline-none last:rounded-b-xl hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @min-[34rem]/settings:px-5";
  const content = (
    <>
      <span className="min-w-0 flex-1">Advanced tuning</span>
      <ChevronRightIcon aria-hidden className="size-4 text-muted-foreground" />
    </>
  );
  if (!upgrade) {
    return (
      <Link href={href} className={row}>
        {content}
      </Link>
    );
  }
  return (
    <>
      {/* Before the button, so the button is still the card's last row (its bottom corners rounded). */}
      <span id={id} hidden>
        {upgrade.title}
      </span>
      <button type="button" aria-describedby={id} aria-haspopup="dialog" onClick={() => setOpen(true)} className={row}>
        {content}
      </button>
      <UpgradeDialog prompt={upgrade} open={open} onOpenChange={setOpen} />
    </>
  );
}

/** Settings → Code changes: what goes out by itself, each switch saved as it's flipped (owners; `owner` false: shown, not changed). */
export function AutopilotSwitches({ projectSlug, settings, owner }: { projectSlug: string; settings: AutopilotSwitchValues; owner: boolean }) {
  const [, startTransition] = useTransition();
  const trpc = useTRPCClient();
  const router = useRouter();
  // The page's queue: flips land in the order made, as server actions did.
  const inOrder = useInOrder();
  const [checked, setChecked] = useState(settings);
  // What's saved, and each switch's latest flip: a refused save shows what's saved, unless it was flipped again since.
  const saved = useRef(settings);
  const flips = useRef<Partial<Record<keyof AutopilotSwitchValues, number>>>({});
  // Not disabled while saving, which would drop keyboard focus: saves run one at a time, in order (useInOrder).
  return SWITCHES.map(([name, label, hint]) => (
    <SettingRow key={name} label={label} description={hint} htmlFor={`autopilot-${name}`} inline>
      <Switch
        id={`autopilot-${name}`}
        checked={checked[name]}
        disabled={!owner}
        aria-describedby={hint && `autopilot-${name}-description`}
        onChange={(event) => {
          const on = event.currentTarget.checked;
          setChecked((current) => ({ ...current, [name]: on }));
          const flip = (flips.current[name] ?? 0) + 1;
          flips.current[name] = flip;
          startTransition(async () => {
            try {
              await inOrder(() => trpc.autopilot.update.mutate({ project: projectSlug, switches: { [name]: on } }));
            } catch (error) {
              if (flips.current[name] === flip) {
                setChecked((current) => ({ ...current, [name]: saved.current[name] }));
              }
              toast.error(autopilotError(error));
              return;
            }
            saved.current = { ...saved.current, [name]: on };
            toast.success(`${label}: ${on ? "on" : "off"}`);
            router.refresh();
          });
        }}
      />
    </SettingRow>
  ));
}

/**
 * The limits: each a row that reads as a sentence, its unit in the field. `info`: what takes longer to say. `field`:
 * the field's width and the room kept for its unit, so the largest number it takes shows whole beside it.
 */
const LIMITS = [
  { name: "minSure", id: "autopilot-min-sure", label: "It's less sure than", unit: "%", min: 50, max: 100, field: "w-28 pr-8", info: undefined },
  { name: "maxReach", id: "autopilot-max-reach", label: "A post has at least", unit: "people", min: 1, max: undefined, field: "w-36 pr-16", info: "Its author, voters, commenters and subscribers." },
  { name: "maxViews", id: "autopilot-max-views", label: "An article has at least", unit: "reads / 30 days", min: 1, max: undefined, field: "w-52 pr-28", info: undefined },
  {
    name: "holdHours",
    id: "autopilot-hold",
    label: "Hold before anything goes out",
    unit: "hours",
    min: 0,
    max: 336,
    field: "w-28 pr-16",
    info: "What goes out by itself waits this long first, so your team can stop it. Drafts don't wait.",
  },
] as const;

function LimitRows({ settings, disabled, readOnly = false, error }: { settings: AutopilotSettingsValues; disabled: boolean; readOnly?: boolean; error?: string }) {
  return (
    <>
      {LIMITS.map(({ name, id, label, unit, min, max, field, info }) => (
        // Beside its label on phones too: the row reads as one sentence ("A post has at least 25 people").
        <SettingRow key={name} label={label} htmlFor={id} info={info} inline>
          <span className="relative block">
            <Input
              id={id}
              name={name}
              type="number"
              inputMode="numeric"
              min={min}
              max={max}
              required
              disabled={disabled}
              readOnly={readOnly}
              defaultValue={settings[name]}
              aria-describedby={`${id}-unit`}
              aria-invalid={error ? true : undefined}
              // No arrows in the field: they'd take the room its number needs (the arrow keys still step it).
              className={cn("[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none", field)}
            />
            <span id={`${id}-unit`} className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-sm text-muted-foreground">
              {unit}
            </span>
          </span>
        </SettingRow>
      ))}
      {error && (
        <SettingBlock>
          <FieldError>{error}</FieldError>
        </SettingBlock>
      )}
    </>
  );
}

/**
 * Settings → Code changes' limits (owners; `owner` false: shown, not changed, and no form for "Save changes" to wait
 * on): what always waits for someone, and how long the rest waits first. Saved by the page's "Save changes".
 */
export function AutopilotSettingsForm({ projectSlug, settings, owner }: { projectSlug: string; settings: AutopilotSettingsValues; owner: boolean }) {
  return owner ? <LimitsForm projectSlug={projectSlug} settings={settings} /> : <LimitRows settings={settings} disabled />;
}

function LimitsForm({ projectSlug, settings }: { projectSlug: string; settings: AutopilotSettingsValues }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const inOrder = useInOrder();
  const { state, pending, form } = useCustomizeForm({
    save: async (_prev, formData) => {
      // Blank isn't 0 (Number("") is): sent as no number, which autopilot.update refuses, as it does one out of range.
      const whole = (name: string) => {
        const raw = formData.get(name);
        return typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
      };
      try {
        await inOrder(() =>
          trpc.autopilot.update.mutate({
            project: projectSlug,
            limits: { minSure: whole("minSure"), maxReach: whole("maxReach"), maxViews: whole("maxViews"), holdHours: whole("holdHours") },
          }),
        );
      } catch (error) {
        return { error: autopilotError(error) };
      }
      toast.success("Autopilot's settings saved");
      router.refresh();
      return {};
    },
  });
  return (
    // Still while saving. Read-only, not disabled or inert: disabled fields would drop out of what the form holds,
    // which "Save changes" compares with what's saved, and either would take focus from the field Enter was pressed in.
    <form {...form} aria-busy={pending} className="flex flex-col divide-y">
      <LimitRows settings={settings} disabled={false} readOnly={pending} error={state.error} />
    </form>
  );
}

/**
 * Settings → Code changes → Emails (owners change it, saved as each changes): owners always; admins too, by their switch;
 * and the team members picked, as chips, with "Add" listing the rest.
 */
export function AutopilotRecipientsForm({
  projectSlug,
  owner,
  admins,
  members,
}: {
  projectSlug: string;
  owner: boolean;
  admins: boolean;
  /** The team past its owners: each one's name, role and whether they're told. */
  members: { userId: string; name: string; role: "ADMIN" | "MEMBER"; told: boolean }[];
}) {
  const [, startTransition] = useTransition();
  const trpc = useTRPCClient();
  const router = useRouter();
  // The page's queue: each change sends all of it, landing in the order made.
  const inOrder = useInOrder();
  const [picked, setPicked] = useState(() => ({ admins, told: members.filter((member) => member.told).map((member) => member.userId) }));
  // What's saved, and the latest change: a refused save shows what's saved, unless something changed again since.
  const saved = useRef(picked);
  const changes = useRef(0);
  const add = useRef<HTMLButtonElement>(null);
  // Not disabled while saving, which would drop keyboard focus: each change sends all of it, one save after another.
  const save = (next: typeof picked) => {
    setPicked(next);
    const change = ++changes.current;
    startTransition(async () => {
      try {
        await inOrder(() => trpc.autopilot.update.mutate({ project: projectSlug, tellAdmins: next.admins, told: next.told }));
      } catch (error) {
        if (changes.current === change) {
          setPicked(saved.current);
        }
        toast.error(autopilotError(error, "Couldn't save. Try again."));
        return;
      }
      saved.current = next;
      toast.success("Emails saved");
      router.refresh();
    });
  };
  const told = members.filter((member) => picked.told.includes(member.userId));
  const rest = members.filter((member) => !picked.told.includes(member.userId));
  return (
    <>
      <SettingRow label="Owners" info="Owners always hear when something customers see goes out by itself. Everyone picks how often they get these emails in Code changes' options." inline>
        <span className="text-sm text-muted-foreground">Always</span>
      </SettingRow>
      <SettingRow label="Admins" htmlFor="autopilot-tell-admins" inline>
        <Switch id="autopilot-tell-admins" checked={picked.admins} disabled={!owner} onChange={(event) => save({ ...picked, admins: event.currentTarget.checked })} />
      </SettingRow>
      {members.length > 0 && (
        <SettingRow label="Others">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 @min-[34rem]/settings:max-w-[26rem] @min-[34rem]/settings:justify-end">
            <ul aria-label="Others who get Autopilot's emails" className="contents">
              {told.map((member) => (
                <li key={member.userId} className={cn("flex max-w-full items-center gap-0.5 rounded-lg bg-muted py-0.5 pl-2.5 text-sm", owner ? "pr-0.5" : "pr-2.5")}>
                  <span className="min-w-0 break-words">{member.name}</span>
                  {owner && (
                    <button
                      type="button"
                      aria-label={`Remove ${member.name}`}
                      className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      onClick={() => {
                        save({ ...picked, told: picked.told.filter((userId) => userId !== member.userId) });
                        // Its button is gone: focus goes to Add, not to the top of the page.
                        add.current?.focus();
                      }}
                    >
                      <XIcon aria-hidden className="size-3.5" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {!owner && told.length === 0 && <span className="text-sm text-muted-foreground">No one</span>}
            {owner && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  // Focusable with no one left to add (removing a chip sends focus here).
                  render={<Button ref={add} type="button" variant="outline" size="sm" className="rounded-full" disabled={rest.length === 0} focusableWhenDisabled />}
                  aria-label="Add someone to Autopilot's emails"
                >
                  <PlusIcon />
                  Add
                </DropdownMenuTrigger>
                {/* As wide as its names, up to the screen's width: a long one wraps there. */}
                <DropdownMenuContent align="end" className="w-auto max-w-[calc(100vw-2rem)] min-w-40">
                  {rest.map((member) => (
                    <DropdownMenuItem key={member.userId} className="break-words whitespace-normal" onClick={() => save({ ...picked, told: [...picked.told, member.userId] })}>
                      {member.name}{" "}
                      <span className="text-muted-foreground">{member.role === "ADMIN" ? "Admin" : "Member"}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </SettingRow>
      )}
    </>
  );
}

/** Where the browser says they are; null on the server (it can't know). */
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const noSubscribe = () => () => {};

const EMAILS = [
  { value: "AS_THEY_HAPPEN", label: "As they happen" },
  { value: "DIGEST", label: "Daily digest" },
  { value: "OFF", label: "Off" },
] as const;

/**
 * "Code changes emails", in Code changes' options (AutopilotOptions): as each change is analysed, a daily digest, or off. Saved as it's
 * picked; one picked while another is on its way is saved after it (the options stay focusable).
 */
export function AutopilotEmailsChoice({ choice, timeZone }: { choice: "AS_THEY_HAPPEN" | "DIGEST" | "OFF"; timeZone: string | null }) {
  const [pending, startTransition] = useTransition();
  const trpc = useTRPCClient();
  const router = useRouter();
  const here = useSyncExternalStore(noSubscribe, browserZone, () => null);
  // The digest's time zone as saved: shown, so someone who moved sees it's not where they are now.
  const [zone, setZone] = useState(timeZone);
  const [givenZone, setGivenZone] = useState(timeZone);
  // What's saved: a choice that isn't (signed out meanwhile, say) goes back to it.
  const [saved, setSaved] = useState(choice);
  const [picked, setPicked] = useState(choice);
  // Changed elsewhere (another tab) and the page refreshed: that's what's saved now, unless a save here is on its way.
  const [given, setGiven] = useState(choice);
  if (given !== choice && !pending) {
    setGiven(choice);
    setSaved(choice);
    setPicked(choice);
  }
  // Likewise its time zone, saved again elsewhere.
  if (givenZone !== timeZone && !pending) {
    setGivenZone(timeZone);
    setZone(timeZone);
  }
  // A pick made while another is being saved goes out once that one is answered: the last pick is what's saved.
  const saving = useRef(false);
  const queued = useRef<typeof choice | null>(null);
  const pick = (value: typeof choice) => {
    setPicked(value);
    if (saving.current) {
      queued.current = value;
      return;
    }
    saving.current = true;
    startTransition(async () => {
      let last = saved;
      for (let next: typeof choice | null = value; next; next = queued.current) {
        queued.current = null;
        // The digest comes in the morning where they are: the time zone their browser reports.
        const result: { error?: string } = await trpc.account.setAutopilotEmails
          .mutate({ choice: next, timeZone: browserZone() })
          .catch((error: unknown) => ({ error: refusalOr(error, "Couldn't reach Tuti. Try again.") }));
        if (result.error) {
          queued.current = null;
          saving.current = false;
          setPicked(last);
          toast.error(result.error);
          // An earlier pick in the queue was saved: the page as saved, as below.
          if (last !== saved) {
            router.refresh();
          }
          return;
        }
        last = next;
        setSaved(next);
        if (next === "DIGEST") {
          setZone(browserZone());
        }
      }
      saving.current = false;
      // The page as saved: a refresh after it compares against this, so a choice saved in another tab shows.
      router.refresh();
      toast.success("Saved");
    });
  };
  const digest = picked === "DIGEST" && zone;
  return (
    <SettingRow
      label={<span id="autopilot-emails">Code changes emails</span>}
      description={
        <span id="autopilot-emails-description">
          {digest ? `Daily at 8 am (${zone}).${here && here !== zone ? ` Pick it again to use ${here}.` : ""}` : "About merged pull requests in your projects."}
        </span>
      }
      info={
        <div className="flex flex-col gap-2">
          <p>
            <span className="font-medium">As they happen:</span> an email when a merged pull request has updates (several merged within ten minutes in one).
          </p>
          <p>
            <span className="font-medium">Daily digest:</span> one email at 8 am with everything still waiting for you; none on a day with nothing.
          </p>
          <p>
            <span className="font-medium">Off:</span> none. If you own a project, you still hear what goes out by itself.
          </p>
        </div>
      }
    >
      {/* The digest picked again (moved since): saved again, with where their browser says they are now. A click, as a
          radio that's already checked doesn't change; a key's or a label's click arrives as the radio's too. */}
      <div className="flex" aria-busy={pending || undefined} onClick={(event) => picked === "DIGEST" && event.target instanceof HTMLInputElement && event.target.value === "DIGEST" && pick("DIGEST")}>
        <Segmented
          name="autopilotEmails"
          options={EMAILS}
          value={picked}
          onValueChange={pick}
          aria-labelledby="autopilot-emails"
          aria-describedby="autopilot-emails-description"
          className="@max-[34rem]/settings:w-full"
        />
      </div>
    </SettingRow>
  );
}
