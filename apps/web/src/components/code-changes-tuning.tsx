"use client";

import { cn } from "cn";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { useCustomizeForm, useFieldChanged } from "@/components/customize-shell";
import { SettingsCard, SettingsPane, SettingRow } from "@/components/settings-card";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import type { CodeChangesTuning } from "@/server/operations/code-changes-tuning";

type Key = keyof CodeChangesTuning["values"];
type Value = CodeChangesTuning["values"][Key];

/** A field's text against a value's: numbers as numbers ("06" is 6), options as text. */
function same(text: string, value: string): boolean {
  const typed = text.trim();
  return typed === value || (typed !== "" && value !== "" && Number(typed) === Number(value));
}

/** A value as the page shows it: a probability in percent, a number with separators, an option capitalised. */
function shown(value: Value["value"], range: Value["range"]): string {
  if (typeof value === "string") {
    return value.charAt(0).toUpperCase() + value.slice(1);
  }
  return range.kind === "probability" ? `${Math.round(value * 100)}%` : value.toLocaleString("en-US");
}

/** A range's bound in whole percents inside it (the server checks the exact range). */
const percent = (n: number, round: (n: number) => number) => round(Number((n * 100).toFixed(6)));

/** The form's value for it: percent for a probability. */
const field = (value: Value["value"], range: Value["range"]) => (typeof value === "number" && range.kind === "probability" ? String(Math.round(value * 100)) : String(value));

/** A saved value that differs from the server's in use, or one clamped (what's saved isn't what's used, even at the default). */
const overridden = (value: Value) => value.saved !== null && (value.saved !== value.default || value.clamped);

/**
 * Each value's row (named by `labels`, `TUNING`'s, as everywhere else): its tradeoff behind the label's ⓘ (`info`), and for
 * a number what its field says after it (`unit`; a probability's "%" and a count's range otherwise) with the field's
 * width and the room kept for that (a row with its own `unit` says its range behind the ⓘ).
 */
const ROWS: Record<Key, { info: string; unit?: string; field?: string }> = {
  "propose.edit.maybe": { info: "Lower catches more; higher means fewer to review." },
  "propose.newArticle.maybe": { info: "Lower fills more gaps; higher avoids duplicates." },
  "redecide.whenNewArticle": { info: "Lower checks more and costs more." },
  "decide.rounds": { info: "More finds more, costs more." },
  "write.rounds": { info: "More is closer to the product, costs more." },
  "decide.reasoning": { info: "Better on hard changes, slower." },
  "context.diffChars": {
    info: "Characters of the diff read at once. Tuti AI looks up the rest for the help center, but what the changelog and posts hear about is decided from this much only (20,000 characters at most).",
    unit: "chars",
    field: "w-36 pr-14",
  },
};
const KEYS = Object.keys(ROWS) as Key[];
/** The keys in their cards' order: the probabilities ("How sure it must be"), then the rest ("How much it reads"). */
const cardsOf = (tuning: CodeChangesTuning) => {
  const sure = KEYS.filter((key) => tuning.values[key].range.kind === "probability");
  return [sure, KEYS.filter((key) => !sure.includes(key))] as const;
};
/** A value's own or the server's, as its field holds it. */
const stored = (value: Value) => field(value.saved ?? value.default, value.range);

type Props = {
  projectSlug: string;
  tuning: CodeChangesTuning;
  /** Each value's name (`TUNING`'s label). */
  labels: Record<Key, string>;
  owner: boolean;
};

/**
 * Settings → Code changes → Advanced tuning: Autopilot's values for this project, as two cards of rows. Owners change
 * them on a plan with it; admins, and everyone on a plan without it, see them read-only (`notice` says why, with the
 * way to Business). Each value keeps the server's range and says "Changed from" the server's. The page saves one way,
 * "Save changes" in its header: Reset and "Reset to defaults" only put the server's value back in their fields for it.
 * After a save that changed something the form starts again from what's stored, so its fields never show text older
 * than the save.
 */
export function CodeChangesTuningSettings({
  back,
  lastChanged,
  notice,
  ...props
}: Props & {
  /** The page it's a part of. */
  back: { href: string; label: string };
  /** Who changed the values last, and when ("by Olive 2 hours ago"), or null. */
  lastChanged: string | null;
  /** Where the plan doesn't include it: what it needs (PlanNotice). */
  notice: ReactNode;
}) {
  const { tuning, labels, owner } = props;
  const editable = owner && tuning.available;
  // What's stored: the form, and what was reset in it, start again as it changes (see formKey).
  const storedNow = JSON.stringify([tuning.updatedAt, KEYS.map((key) => tuning.values[key].saved)]);
  const cards = useRef<HTMLDivElement>(null);
  // While it saves, nothing is reset: the form starts again once saved, and a reset made meanwhile would be lost.
  const [saving, setSaving] = useState(false);
  // The form starts again from what's stored, but not while it saves: a refresh landing meanwhile (another owner's change)
  // would unlock it and show what was stored before; the save's own refresh starts it again. Nor while it shows a save's
  // error: that, and what was typed, stay until a save goes through (fields not typed in show what's stored meanwhile).
  const [failed, setFailed] = useState(false);
  const [formKey, setFormKey] = useState(storedNow);
  if (formKey !== storedNow && !saving && !failed) {
    setFormKey(storedNow);
  }
  // The values reset since the form started: Save sends "" for those, so they follow the server again.
  const [reset, setReset] = useState<{ formKey: string; keys: Key[] }>({ formKey, keys: [] });
  // A value no longer saved (another owner's change) has nothing left to reset, even once saved again; nor does a page
  // no longer editable (the form, made again, shows what's stored).
  const resets = editable && reset.formKey === formKey ? reset.keys.filter((key) => tuning.values[key].saved !== null) : [];
  if (reset.formKey === formKey && resets.length !== reset.keys.length) {
    setReset({ formKey, keys: resets });
  }
  const setResets = (keys: Key[]) => setReset({ formKey, keys });
  /** Puts the server's value back in each field, for Save. */
  const putBack = (keys: Key[], row = false) => {
    const fields = cards.current?.querySelector("form")?.elements;
    for (const key of keys) {
      const input = fields?.namedItem(key);
      const value = tuning.values[key];
      if (input instanceof HTMLInputElement || input instanceof RadioNodeList) {
        input.value = field(value.default, value.range);
      }
    }
    setResets([...new Set([...resets, ...keys.filter((key) => tuning.values[key].saved !== null)])]);
    setTyped(offDefault().length > 0);
    // A row's Reset goes once used: focus goes to the field it reset ("Reset to defaults" stays, and keeps it).
    if (row) {
      const input = fields?.namedItem(keys[0]!);
      const target = input instanceof RadioNodeList ? [...input].find((option) => (option as HTMLInputElement).checked) : input;
      (target as HTMLElement | null | undefined)?.focus();
    }
  };
  const resettable = KEYS.filter((key) => tuning.values[key].saved !== null && !resets.includes(key));
  // The fields that show something other than the default now, typed and not saved included.
  const offDefault = () => {
    const fields = cards.current?.querySelector("form")?.elements;
    return KEYS.filter((key) => {
      const input = fields?.namedItem(key);
      const value = tuning.values[key];
      return (input instanceof HTMLInputElement || input instanceof RadioNodeList) && input.value !== field(value.default, value.range);
    });
  };
  const [typed, setTyped] = useState(false);
  // Saved (the form starts again from what's saved): nothing typed is left.
  const [typedFor, setTypedFor] = useState(formKey);
  if (typedFor !== formKey || (!editable && typed)) {
    setTypedFor(formKey);
    setTyped(false);
  }
  /** "Reset to defaults": every field back to its default, saved or only typed; the saved ones are reset when saved. */
  const resetAll = () => {
    const typedOnly = offDefault().filter((key) => !resettable.includes(key));
    putBack([...resettable, ...typedOnly]);
    // A field only typed in has nothing to reset when saved: the form hears of its new value itself.
    if (typedOnly.length > 0) {
      cards.current?.querySelector("form")?.dispatchEvent(new Event("change", { bubbles: true }));
    }
    setTyped(false);
  };

  return (
    <SettingsPane
      title="Advanced tuning"
      back={back}
      actions={
        editable && (
          // There with nothing to reset too, so it keeps focus once used.
          // "Reset" on phones, where the header has no room for the rest beside the way back, and less padding there so
          // "Code changes" fits whole beside it and Save changes.
          <Button type="button" variant="ghost" aria-label="Reset to defaults" className="@max-[48rem]/app:px-1.5" disabled={(resettable.length === 0 && !typed) || saving} focusableWhenDisabled onClick={resetAll}>
            <span className="@max-[48rem]/app:hidden">Reset to defaults</span>
            <span className="@min-[48rem]/app:hidden">Reset</span>
          </Button>
        )
      }
    >
      {notice}
      {tuning.available && !owner && <p className="-mb-3 text-sm text-muted-foreground">Only owners change these.</p>}
      <div ref={cards} className="flex flex-col gap-7" onInput={() => setTyped(offDefault().length > 0)} onChange={() => setTyped(offDefault().length > 0)}>
        {editable ? (
          <TuningForm key={formKey} {...props} resets={resets} setResets={setResets} onReset={(key) => putBack([key], true)} onPending={setSaving} onFailed={setFailed} />
        ) : (
          // Read-only, it shows what's stored: no reset made before.
          <TuningCards tuning={tuning} labels={labels} resets={[]} />
        )}
      </div>
      {lastChanged && <p className="-mt-3 text-xs text-muted-foreground">Last changed {lastChanged}</p>}
    </SettingsPane>
  );
}

/** The cards as a form of the page's, saved by "Save changes" in its header. */
function TuningForm({
  projectSlug,
  tuning,
  labels,
  resets,
  setResets,
  onReset,
  onPending,
  onFailed,
}: Props & {
  resets: Key[];
  setResets: (keys: Key[]) => void;
  onReset: (key: Key) => void;
  /** Told while it saves. */
  onPending: (pending: boolean) => void;
  /** Told while it shows a save's error. */
  onFailed: (failed: boolean) => void;
}) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const { state, pending, dirty, form } = useCustomizeForm({
    // What "Save changes" compares with: what's stored, which a kept form follows, in the fields' order; nothing reset.
    saved: [["resets", ""], ...cardsOf(tuning).flat().map((key): [string, string] => [key, stored(tuning.values[key])])],
    save: async (_prev, formData) => {
      // Only what differs from what's saved is sent, so a page opened earlier doesn't undo another owner's values: a field
      // typed back to the server's value clears the project's; a reset one clears it even where it only shows as the
      // server's (0.395 shows as 40%); an untouched one that merely shows as the server's isn't sent.
      // Each as codeChangesTuning.update takes it: a number (a probability in percent on the form, 0 to 1 sent) or one of
      // its options; null for the server's.
      const changes: Partial<Record<Key, number | string | null>> = {};
      const value = (key: Key, text: string) => {
        const number = Number(text);
        return text === "" ? null : Number.isFinite(number) ? (tuning.values[key].range.kind === "probability" ? number / 100 : number) : text;
      };
      for (const key of KEYS) {
        const { saved, default: fallback, range } = tuning.values[key];
        const sent = formData.get(key);
        if (typeof sent !== "string") {
          continue;
        }
        if (!same(sent, field(saved ?? fallback, range))) {
          changes[key] = value(key, saved !== null && same(sent, field(fallback, range)) ? "" : sent.trim());
        } else if (saved !== null && resets.includes(key) && same(sent, field(fallback, range))) {
          changes[key] = null;
        }
      }
      try {
        await trpc.codeChangesTuning.update.mutate({ project: projectSlug, ...changes });
      } catch (error) {
        return { error: errorMessage(error) };
      }
      toast.success("Advanced tuning saved");
      // The page's new form shows what's saved, once the refresh is in.
      router.refresh();
      return {};
    },
  });
  // What was reset is a field of the form: a reset that leaves a field's text as it was (0.495 shows as the server's
  // 50%) is still a change to save, and "Save changes" hears of each reset, which no one typed.
  // Each says false as the form goes (a project no longer editable), or the page would stop following what's stored.
  useEffect(() => onPending(pending), [onPending, pending]);
  // A save's error goes once there's nothing left to save (another owner saved the same). The form stays as it is,
  // following what's stored, until a save goes through: started again, it would take the field being typed in away.
  const [settled, setSettled] = useState<typeof state | null>(null);
  if (state.error && !dirty && !pending && settled !== state) {
    setSettled(state);
  }
  const error = settled === state ? undefined : state.error;
  useEffect(() => onFailed(!!state.error), [onFailed, state.error]);
  useEffect(
    () => () => {
      onPending(false);
      onFailed(false);
    },
    [onPending, onFailed],
  );
  const reset = useRef<HTMLInputElement>(null);
  useFieldChanged(reset, resets.join());
  // A refresh while the form is kept (another owner's save) moves each field's default, but not what it shows: React set
  // each radio's checked, and each number's value, as it mounted (only a hydrated number follows its default). A field
  // that still shows what was stored is moved here, or the next save would put the old value back; one typed in, even
  // before the page's scripts loaded, stays.
  const last = useRef<Partial<Record<Key, string>>>({});
  useEffect(() => {
    const fields = form.ref.current?.elements;
    const before = last.current;
    last.current = Object.fromEntries(KEYS.map((key) => [key, stored(tuning.values[key])]));
    const moved = KEYS.filter((key) => {
      const input = fields?.namedItem(key);
      const value = last.current[key]!;
      if (!(input instanceof RadioNodeList || input instanceof HTMLInputElement) || resets.includes(key) || input.value !== before[key] || input.value === value) {
        return false;
      }
      input.value = value;
      return true;
    });
    if (moved.length > 0) {
      form.ref.current?.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }, [form.ref, tuning, resets]);
  return (
    // Locked while saving: the form is new once saved, so an edit made meanwhile would be lost. `inert`, not disabled
    // fields: those would drop out of what the form holds, which "Save changes" compares with what's saved.
    <form
      {...form}
      inert={pending}
      // A field edited after its Reset is the owner's again: no longer a reset.
      onInput={(event) => {
        const name = (event.target as HTMLInputElement).name as Key;
        if (resets.includes(name)) {
          setResets(resets.filter((key) => key !== name));
        }
      }}
      className="flex flex-col gap-7"
    >
      <input ref={reset} type="hidden" name="resets" value={resets.join()} />
      <TuningCards tuning={tuning} labels={labels} resets={resets} onReset={onReset} />
      {error && <FieldError className="-mt-3">{error}</FieldError>}
    </form>
  );
}

/** The values' rows in their two cards. `onReset`: they can be changed, so a changed one has its Reset; without it the fields are disabled (not the ⓘ beside a label). */
function TuningCards({ tuning, labels, resets, onReset }: Pick<Props, "tuning" | "labels"> & { resets: Key[]; onReset?: (key: Key) => void }) {
  const row = (key: Key) => {
    const value = tuning.values[key];
    const { range } = value;
    const { info } = ROWS[key];
    const label = labels[key];
    const own = stored(value);
    const id = `tuning-${key}`;
    const changed = overridden(value) && !resets.includes(key);
    const bounds = range.kind === "probability" ? ([percent(range.min, Math.ceil), percent(range.max, Math.floor)] as const) : range.kind === "integer" ? ([range.min, range.max] as const) : null;
    const between = bounds && `from ${bounds.map((bound) => bound.toLocaleString("en-US")).join(" to ")}`;
    const unit = ROWS[key].unit ?? (range.kind === "probability" ? "%" : bounds?.join("–"));
    return (
      <SettingRow
        key={key}
        label={range.kind === "options" ? <span id={`${id}-label`}>{label}</span> : label}
        htmlFor={range.kind === "options" ? undefined : id}
        // The range goes with what's behind the ⓘ where the field has no room for it.
        info={ROWS[key].unit ? `${info} ${between![0]!.toUpperCase()}${between!.slice(1)}.` : info}
        // A number beside its label on phones too; Thinking's options go under it there.
        inline={range.kind !== "options"}
        description={
          changed && (
            <span id={`${id}-help`} className="font-medium text-foreground">
              Changed from {shown(value.default, range)}
              {value.clamped && `: saved past this server's range, so it's used as ${shown(value.saved!, range)}`}
            </span>
          )
        }
      >
        {changed && onReset && (
          // Its own width on phones too, where a row's control takes the card's (Thinking's options).
          <Button type="button" variant="ghost" size="xs" className="@max-[34rem]/settings:w-auto!" onClick={() => onReset(key)} aria-label={`Reset ${label}`}>
            Reset
          </Button>
        )}
        {range.kind === "options" ? (
          <Segmented
            name={key}
            options={range.options.map((option) => ({ value: option, label: shown(option, range) }))}
            // Read-only, what's stored: a field doesn't follow its default once mounted.
            {...(onReset ? { defaultValue: own } : { value: own })}
            aria-labelledby={`${id}-label`}
            aria-describedby={`${id}-help`}
            disabled={!onReset}
            className="min-w-0"
          />
        ) : (
          <span className="relative block">
            <Input
              id={id}
              name={key}
              type="number"
              inputMode="numeric"
              required
              disabled={!onReset}
              min={bounds![0]}
              max={bounds![1]}
              step={1}
              {...(onReset ? { defaultValue: own } : { value: own })}
              // A percentage is read out with its card's title: how sure Autopilot must be.
              aria-describedby={`${range.kind === "probability" ? "tuning-sure " : ""}${id}-help ${id}-unit`}
              // No arrows in the field: they'd take the room its number needs (the arrow keys still step it).
              className={cn("[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none", ROWS[key].field ?? (range.kind === "probability" ? "w-24 pr-8" : "w-28 pr-14"))}
            />
            <span id={`${id}-unit`} className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-sm text-muted-foreground">
              {unit}
              {/* The range, where the field doesn't show it. */}
              {unit !== bounds!.join("–") && <span className="sr-only">, {between}</span>}
            </span>
          </span>
        )}
      </SettingRow>
    );
  };
  const [sure, rest] = cardsOf(tuning);
  return (
    <>
      <SettingsCard title={<span id="tuning-sure">How sure it must be</span>}>{sure.map(row)}</SettingsCard>
      <SettingsCard title="How much it reads">{rest.map(row)}</SettingsCard>
    </>
  );
}
