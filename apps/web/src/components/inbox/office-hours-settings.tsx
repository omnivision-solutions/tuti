"use client";

import { isTimeZone, type OfficeHours, type Weekday } from "@tuti/shared/office-hours";
import { cn } from "cn";
import { PlusIcon, XIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";

import { useCustomizeForm, useFieldChanged } from "@/components/customize-shell";
import { SettingBlock, SettingRow, SettingsCard } from "@/components/settings-card";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { FORM_DAYS, hoursErrors, nextRange, type Range, type Rows, toHours, toRows } from "@/lib/office-hours-form";

const DAY_NAMES: Record<Weekday, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };

// UTC where the browser doesn't know its own (Etc/Unknown).
const browserZone = () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return isTimeZone(zone) ? zone : "UTC";
};

const CHECK = "Check the hours";

/** What the form sends: the hours, or null for always open (off). */
const valueOf = (on: boolean, timeZone: string, rows: Rows) => JSON.stringify(on ? toHours(timeZone, rows) : null);

/**
 * Settings → Inbox › General's "Office hours" (docs/plan.md, OH2): off (always open) by default; on, the team's time
 * zone and each weekday's hours, saved with the page's "Save changes" (officeHours.update).
 */
export function OfficeHoursSettings({ projectSlug, hours }: { projectSlug: string; hours: OfficeHours | null }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [on, setOn] = useState(hours !== null);
  // Null until first turned on without saved hours: then the browser's zone, once.
  const [zone, setTimeZone] = useState(hours?.timeZone ?? null);
  const timeZone = zone ?? "UTC";
  const [rows, setRows] = useState(() => toRows(hours));
  const value = valueOf(on, timeZone, rows);
  const saved = valueOf(hours !== null, hours?.timeZone ?? "UTC", toRows(hours));
  const field = useRef<HTMLInputElement>(null);
  useFieldChanged(field, value);
  const errors = useMemo(() => (on ? hoursErrors(toHours(timeZone, rows)) : {}), [on, timeZone, rows]);
  // Intl's zones, and the saved one if Intl doesn't list it (an alias, like Asia/Calcutta).
  const zones = useMemo(() => {
    const all = Intl.supportedValuesOf("timeZone");
    return all.includes(timeZone) ? all : [timeZone, ...all];
  }, [timeZone]);

  const { state, pending, dirty, form } = useCustomizeForm({
    saved: [["hours", saved]],
    save: async (_prev, formData) => {
      const sent = JSON.parse(String(formData.get("hours"))) as OfficeHours | null;
      if (sent && Object.keys(hoursErrors(sent)).length > 0) {
        toast.error(CHECK);
        return { error: CHECK };
      }
      try {
        await trpc.officeHours.update.mutate({ project: projectSlug, hours: sent });
      } catch (error) {
        // In a toast too, as AI answers first's does: saved with the page, this card may be off the screen.
        const said = errorMessage(error);
        toast.error(said);
        return { error: said };
      }
      toast.success(sent ? "Office hours saved" : "Office hours off");
      router.refresh();
      return {};
    },
  });

  // Hours saved elsewhere (a teammate's, brought by a refresh): shown, unless they're being edited here.
  const [given, setGiven] = useState(saved);
  if (given !== saved) {
    setGiven(saved);
    if (!dirty) {
      setOn(hours !== null);
      setTimeZone(hours?.timeZone ?? null);
      setRows(toRows(hours));
    }
  }

  const setDay = (day: Weekday, change: (row: Rows[Weekday]) => Rows[Weekday]) => setRows((current) => ({ ...current, [day]: change(current[day]) }));
  const setRange = (day: Weekday, index: number, change: Partial<Range>) =>
    setDay(day, (row) => ({ ...row, ranges: row.ranges.map((range, i) => (i === index ? { ...range, ...change } : range)) }));

  return (
    <form {...form} inert={pending} className="flex flex-col gap-2">
      <input ref={field} type="hidden" name="hours" value={value} />
      <SettingsCard
        id="office-hours"
        title={<label htmlFor="office-hours-on">Office hours</label>}
        action={
          <Switch
            id="office-hours-on"
            checked={on}
            onChange={(event) => {
              const next = event.currentTarget.checked;
              // Turned on for the first time: the browser's zone.
              if (next && zone === null) {
                setTimeZone(browserZone());
              }
              setOn(next);
            }}
          />
        }
      >
        {on ? (
          <>
            <SettingRow label={<span id="office-hours-zone-label">Time zone</span>} htmlFor="office-hours-zone">
              <div className="flex flex-col gap-1">
                <Select items={zones.map((zone) => ({ value: zone, label: zone.replaceAll("_", " ") }))} value={timeZone} onValueChange={(next) => typeof next === "string" && setTimeZone(next)}>
                  <SelectTrigger
                    id="office-hours-zone"
                    aria-labelledby="office-hours-zone-label"
                    aria-invalid={errors.timeZone ? true : undefined}
                    aria-describedby={errors.timeZone ? "office-hours-zone-error" : undefined}
                    className="w-full @min-[34rem]/settings:w-64"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {zones.map((zone) => (
                      <SelectItem key={zone} value={zone}>
                        {zone.replaceAll("_", " ")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {errors.timeZone && <FieldError id="office-hours-zone-error">{errors.timeZone}</FieldError>}
              </div>
            </SettingRow>
            {FORM_DAYS.map((day) => {
              const row = rows[day];
              const name = DAY_NAMES[day];
              // Room for another range: under ten, and a free time left in the day.
              const next = row.ranges.length < 10 ? nextRange(row.ranges) : null;
              return (
                <div key={day} role="group" aria-label={name} className={cn("flex gap-x-5 gap-y-2.5 px-4 py-3.5 @min-[34rem]/settings:flex-row @min-[34rem]/settings:items-start @min-[34rem]/settings:px-5", row.on ? "flex-col" : "items-center")}>
                  <label className="flex h-9 items-center gap-3 font-medium @min-[34rem]/settings:basis-40">
                    <Switch
                      checked={row.on}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        setDay(day, (r) => ({ ...r, on: checked }));
                      }}
                    />
                    {name}
                  </label>
                  {row.on ? (
                    <div className="flex min-w-0 flex-1 flex-col gap-2">
                      {row.ranges.map((range, i) => {
                        const error = errors[`${day}.${i}`];
                        return (
                          <div key={i} className="flex flex-col gap-1">
                            <div className="flex items-center gap-1.5">
                              <Input
                                type="time"
                                aria-label="From"
                                value={range.start}
                                aria-invalid={error ? true : undefined}
                                aria-describedby={error ? `office-hours-${day}-${i}-error` : undefined}
                                onChange={(event) => setRange(day, i, { start: event.currentTarget.value })}
                                className="min-w-0 flex-1 px-2 @min-[34rem]/settings:w-32 @min-[34rem]/settings:flex-none"
                              />
                              <span aria-hidden className="text-muted-foreground">
                                –
                              </span>
                              <Input
                                type="time"
                                aria-label="Until"
                                value={range.end}
                                aria-invalid={error ? true : undefined}
                                aria-describedby={error ? `office-hours-${day}-${i}-error` : undefined}
                                onChange={(event) => setRange(day, i, { end: event.currentTarget.value })}
                                className="min-w-0 flex-1 px-2 @min-[34rem]/settings:w-32 @min-[34rem]/settings:flex-none"
                              />
                              {row.ranges.length > 1 && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-label="Remove hours"
                                  onClick={(event) => {
                                    // The button goes with its range: focus moves to the day's "Add hours" (its first time field when
                                    // the day is still full), not the page's top.
                                    const group = event.currentTarget.closest('[role="group"]');
                                    flushSync(() => setDay(day, (r) => ({ ...r, ranges: r.ranges.filter((_, j) => j !== i) })));
                                    (group?.querySelector<HTMLElement>("[data-add-hours]") ?? group?.querySelector<HTMLElement>('input[type="time"]'))?.focus();
                                  }}
                                >
                                  <XIcon />
                                </Button>
                              )}
                            </div>
                            {error && <FieldError id={`office-hours-${day}-${i}-error`}>{error}</FieldError>}
                          </div>
                        );
                      })}
                      {errors[day] && <FieldError>{errors[day]}</FieldError>}
                      {next && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="self-start"
                          data-add-hours
                          onClick={() => setDay(day, (r) => ({ ...r, ranges: [...r.ranges, next] }))}
                        >
                          <PlusIcon data-icon="inline-start" />
                          Add hours
                        </Button>
                      )}
                    </div>
                  ) : (
                    <p className="ml-auto flex h-9 items-center text-sm text-muted-foreground @min-[34rem]/settings:ml-0">Closed</p>
                  )}
                </div>
              );
            })}
            {errors.days && (
              <SettingBlock>
                <FieldError>{errors.days}</FieldError>
              </SettingBlock>
            )}
          </>
        ) : (
          <p className="px-4 py-3.5 text-sm text-muted-foreground @min-[34rem]/settings:px-5">Always open</p>
        )}
      </SettingsCard>
      {/* "Check the hours" only while they're wrong: each error is beside its field. */}
      {state.error && (state.error !== CHECK || Object.keys(errors).length > 0) && <FieldError>{state.error}</FieldError>}
    </form>
  );
}
