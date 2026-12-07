"use client";

import { useRouter } from "next/navigation";
import { useEffect, useOptimistic, useTransition } from "react";
import { toast } from "sonner";

import { SettingRow } from "@/components/settings-card";
import { refusalOr, useInOrder, useTRPCClient } from "@/components/trpc";
import { Switch } from "@/components/ui/switch";

/**
 * A switch on Account's notifications, saved as it's flipped: a project's new conversations (inbox.newConversationEmails,
 * by email and push), or whether phone notifications show the message (notifications.update, `project`: any of theirs,
 * as it holds in all of them). Not disabled while saving (that drops keyboard focus): saves land in order (useInOrder).
 */
export function NotificationSwitch({
  id,
  label,
  description,
  describedBy = description ? `${id}-description` : undefined,
  setting,
  projectSlug,
  on,
}: {
  id: string;
  label: string;
  description?: string;
  /** What else says what it does (its card's line, for a row named by its project alone). */
  describedBy?: string;
  setting: "newConversations" | "showMessageText";
  projectSlug: string;
  on: boolean;
}) {
  const [, startTransition] = useTransition();
  const trpc = useTRPCClient();
  const router = useRouter();
  const inOrder = useInOrder();
  const [checked, setChecked] = useOptimistic(on);
  return (
    <SettingRow label={label} description={description} htmlFor={id} inline>
      <Switch
        id={id}
        aria-describedby={describedBy}
        checked={checked}
        onChange={(event) => {
          const next = event.currentTarget.checked;
          startTransition(async () => {
            setChecked(next);
            const error = await inOrder<unknown>(() =>
              setting === "newConversations"
                ? trpc.inbox.newConversationEmails.mutate({ project: projectSlug, on: next })
                : trpc.notifications.update.mutate({ project: projectSlug, showMessageText: next }),
            ).then(
              () => undefined,
              (failure: unknown) => refusalOr(failure, "Couldn't reach Tuti. Try again."),
            );
            if (error) {
              toast.error(error);
              return;
            }
            toast.success("Saved");
            router.refresh();
          });
        }}
      />
    </SettingRow>
  );
}

/**
 * Arrived by a link to a setting here (`#<id>`, from the Inbox's or Code changes' options): its control focused (the
 * switch, or the picked choice), so the keyboard goes on from it, and its row in the middle of the screen, clear of a
 * phone's sticky bars (the browser's own scroll puts it under them).
 */
export function FocusLinked() {
  useEffect(() => {
    let id = "";
    try {
      id = decodeURIComponent(location.hash.slice(1));
    } catch {
      // A malformed address (`#%`): no target, not the error screen.
    }
    const target = id ? document.getElementById(id) : null;
    if (!target) {
      return;
    }
    (target instanceof HTMLInputElement ? target : target.querySelector<HTMLElement>("input:checked"))?.focus({ preventScroll: true });
    (target.closest("[data-slot=setting-row]") ?? target).scrollIntoView({ block: "center" });
  }, []);
  return null;
}
