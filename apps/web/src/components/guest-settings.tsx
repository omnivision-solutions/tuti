"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useId, useOptimistic, useTransition } from "react";
import { toast } from "sonner";

import { SettingRow, SettingsCard } from "@/components/settings-card";
import { errorMessage, useInOrder, useTRPCClient } from "@/components/trpc";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";

export type GuestSettingValues = { guests: boolean; moderation: keyof typeof HOLDS; holdComments: boolean };

const HOLDS = { off: "Off", guests: "Guests", everyone_outside_team: "Everyone outside the team" } as const;

/** What a save's toast says it did. */
const SAVED = {
  guests: (on: boolean) => (on ? "Guests can post and vote" : "Guests can't post or vote"),
  moderation: (hold: keyof typeof HOLDS) => `Hold for approval: ${HOLDS[hold]}`,
  holdComments: (on: boolean) => (on ? "Comments are held too" : "Comments aren't held"),
};

/**
 * Settings → Feedback › General's guests (Posting and voting, after `children`: its other rows) and hold for approval
 * (Moderation), from feedback.settings, each saved as it's changed, one at a time in order (useInOrder). A private
 * portal takes no guests, so its switch is off and disabled there.
 */
export function GuestSettings({ projectSlug, values, privatePortal, children }: { projectSlug: string; values: GuestSettingValues; privatePortal: boolean; children?: ReactNode }) {
  const [, startTransition] = useTransition();
  const trpc = useTRPCClient();
  const router = useRouter();
  const inOrder = useInOrder();
  const id = useId();
  const [shown, setShown] = useOptimistic(values);
  const save = <K extends keyof GuestSettingValues>(field: K, value: GuestSettingValues[K]) =>
    startTransition(async () => {
      setShown((now) => ({ ...now, [field]: value }));
      try {
        await inOrder(() => trpc.feedback.settings.mutate({ project: projectSlug, [field]: value }));
      } catch (error) {
        toast.error(errorMessage(error));
        return;
      }
      toast.success((SAVED[field] as (value: GuestSettingValues[K]) => string)(value));
      // What's shown is what the page read.
      router.refresh();
    });
  return (
    <>
      <SettingsCard id="posting-and-voting" title="Posting and voting">
        {children}
        <SettingRow label="Guests can post and vote" description={privatePortal ? "Your portal is private." : "Without signing in."} htmlFor={`${id}-guests`} inline>
          <Switch
            id={`${id}-guests`}
            aria-describedby={`${id}-guests-description`}
            checked={shown.guests && !privatePortal}
            disabled={privatePortal}
            onChange={(event) => save("guests", event.currentTarget.checked)}
          />
        </SettingRow>
      </SettingsCard>
      <SettingsCard id="moderation" title="Moderation">
        <SettingRow label="Hold for approval" htmlFor={`${id}-hold`}>
          <Select items={HOLDS} value={shown.moderation} onValueChange={(value) => save("moderation", value as keyof typeof HOLDS)}>
            <SelectTrigger id={`${id}-hold`} className="w-full @min-[34rem]/settings:w-60">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(HOLDS).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
        {shown.moderation !== "off" && (
          <SettingRow label="Comments too" htmlFor={`${id}-comments`} inline>
            <Switch id={`${id}-comments`} checked={shown.holdComments} onChange={(event) => save("holdComments", event.currentTarget.checked)} />
          </SettingRow>
        )}
      </SettingsCard>
    </>
  );
}
