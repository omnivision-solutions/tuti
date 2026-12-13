"use client";

import { cn } from "cn";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactNode, startTransition, useRef, useState } from "react";
import { toast } from "sonner";

import { Switch } from "@/components/ui/switch";
import { refusalOr, useTRPCClient } from "@/components/trpc";

type Setting = "ownPosts" | "followedPosts" | "changelog" | "unsubscribed";

/** A portal's Account: which of the project's emails the signed-in person gets, each switch saved at once. */
export function EmailSettings({
  projectSlug,
  projectName,
  saved,
  notice,
  canStop = true,
  changelog = true,
  changelogWaiting = false,
  posts = true,
}: {
  projectSlug: string;
  projectName: string;
  saved: Record<Setting, boolean>;
  /** Above the switches: what's still needed for these emails to come (confirming the address). */
  notice?: ReactNode;
  /** Whether they may turn the project's emails off: only with an address they've proven (the opt-out counts against it). */
  canStop?: boolean;
  /** Whether the changelog is emailed here at all (a private portal's isn't): its switch only then. */
  changelog?: boolean;
  /** The project can't email its changelog for now (changelogEmailNeeds): its switch says so, and only turns it off. */
  changelogWaiting?: boolean;
  /** Whether the project emails them about posts (not its team): those switches only then. */
  posts?: boolean;
}) {
  const t = useTranslations("account");
  const client = useTRPCClient();
  const router = useRouter();
  const [settings, setSettings] = useState(saved);
  // While the project can't email its changelog, its switch only turns it off (emailPreferences.update refuses on): one
  // that hasn't shown on since the page opened can't be used. One that has stays usable (turning it off doesn't take it
  // away under the keyboard, and a reader whose Email me nothing is off again gets it back), and the lock goes once the
  // page reads that the project can email.
  const [changelogWasOn, setChangelogWasOn] = useState(saved.changelog);
  if (settings.changelog && !settings.unsubscribed && !changelogWasOn) {
    setChangelogWasOn(true);
  }
  const changelogLocked = !!changelogWaiting && !changelogWasOn;
  // What the switches show, what the server has, and the saves, one after another: each sends the latest choice
  // when its turn comes, so the last click is what's saved. Clicks per switch, so a failed save knows if one came since.
  const latest = useRef(saved);
  const confirmed = useRef(saved);
  const saves = useRef(Promise.resolve());
  const clicks = useRef<Record<Setting, number>>({ ownPosts: 0, followedPosts: 0, changelog: 0, unsubscribed: 0 });

  const show = (setting: Setting, on: boolean) => {
    latest.current = { ...latest.current, [setting]: on };
    setSettings(latest.current);
  };

  const change = (setting: Setting, on: boolean) => {
    show(setting, on);
    const click = ++clicks.current[setting];
    const changelogClicks = clicks.current.changelog;
    saves.current = saves.current.then(async () => {
      const wanted = latest.current[setting];
      if (wanted === confirmed.current[setting]) {
        return;
      }
      // emailPreferences.update; the changelog's emails in the page's language where the reader has none saved (the call
      // says it from a language's address, as the subscribe form's).
      let result: { error?: string; changelog?: boolean };
      try {
        const now = await client.emailPreferences.update.mutate({ project: projectSlug, [setting]: wanted });
        result = setting === "unsubscribed" ? { changelog: now.changelog } : {};
      } catch (error) {
        // A refusal says why (an address not confirmed, emails turned off); anything else (a 500, offline) the page's own line.
        result = { error: refusalOr(error, t("saveFailed")) };
      }
      const { error } = result;
      if (!error) {
        confirmed.current = { ...confirmed.current, [setting]: wanted };
        // The page read again with the save (as the server action did), and what it shows with it.
        startTransition(() => {
          router.refresh();
          // Stopping emails or not changes whether the changelog reaches them: what the server has now, so a click on it
          // since is saved against that next; shown as the server says unless it was clicked since this save was queued.
          if (result.changelog !== undefined) {
            confirmed.current = { ...confirmed.current, changelog: result.changelog };
            if (clicks.current.changelog === changelogClicks) {
              show("changelog", result.changelog);
            }
          }
        });
        toast.success(t("saved"));
        return;
      }
      toast.error(error);
      // Back to what's saved, unless they've clicked it again since (that choice is saved next).
      if (clicks.current[setting] === click) {
        show(setting, confirmed.current[setting]);
      }
    });
  };

  const row = (setting: Setting, label: string, description: string, disabled = false) => (
    // No lines between rows, except above "Email me nothing", which turns off the ones above it.
    <div className={cn("flex items-start justify-between gap-4 px-4 py-3.5 sm:gap-6 sm:px-5 sm:py-4", setting === "unsubscribed" && "border-t")}>
      <div className="flex flex-col gap-0.5">
        {/* Greyed with its switch (while "Email me nothing" is on, nothing it names is sent), still readable. */}
        <label htmlFor={`email-${setting}`} className={cn("text-[0.9375rem] font-medium", disabled && "text-muted-foreground")}>
          {label}
        </label>
        <p id={`email-${setting}-description`} className="text-sm text-muted-foreground">
          {description}
        </p>
      </div>
      <Switch
        id={`email-${setting}`}
        aria-describedby={`email-${setting}-description`}
        className="mt-0.5"
        checked={setting === "unsubscribed" ? settings.unsubscribed : settings[setting] && !settings.unsubscribed}
        // Not while saving: a switch disabled under the keyboard loses its focus. Each saves only itself.
        disabled={disabled}
        onChange={(event) => change(setting, event.currentTarget.checked)}
      />
    </div>
  );

  return (
    <>
      {notice}
      <div className="flex flex-col rounded-xl bg-card shadow-card ring-1 ring-card-edge">
        {/* Reply emails go only to a post's voters (reply-email.ts); writing a post votes for it. */}
        {posts && row("ownPosts", t("ownPosts"), t("ownPostsDescription"), settings.unsubscribed)}
        {posts &&
          row("followedPosts", t("followedPosts"), t("followedPostsDescription"), settings.unsubscribed)}
        {/* Its subscription at their address, confirmed at once: so only with an address they've proven, as stopping. */}
        {changelog && row("changelog", t("changelog"), t(changelogWaiting ? "changelogWaiting" : "changelogDescription", { name: projectName }), settings.unsubscribed || !canStop || changelogLocked)}
        {/* The opt-out covers emails about posts (audienceReach) and the changelog's (changelogReach): support replies and sign-in emails don't read it. */}
        {/* The team's too: it's what stops their changelog emails (they get none about posts), and their way back from it. */}
        {row(
          "unsubscribed",
          t("nothing", { name: projectName }),
          posts ? t("nothingDescription") : t("nothingTeamDescription"),
          // Already stopped, it can still be turned back on.
          !canStop && !settings.unsubscribed,
        )}
      </div>
    </>
  );
}
