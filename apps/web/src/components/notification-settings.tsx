"use client";

import { useRouter } from "next/navigation";
import { useOptimistic, useTransition } from "react";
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
  setting,
  projectSlug,
  on,
}: {
  id: string;
  label: string;
  description?: string;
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
        aria-describedby={description ? `${id}-description` : undefined}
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
