"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";

import { errorMessage, useTRPCClient } from "@/components/trpc";
import { Button } from "@/components/ui/button";

/** Settings → Integrations' Slack Remove: the token is deleted at once (Add to Slack brings it back). */
export function SlackRemoveButton({ projectSlug }: { projectSlug: string }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant="outline"
      size="sm"
      className="shrink-0"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          try {
            await trpc.slack.remove.mutate({ project: projectSlug });
          } catch (error) {
            toast.error(errorMessage(error));
            return;
          }
          toast.success("Slack removed");
          router.refresh();
        })
      }
    >
      Remove
    </Button>
  );
}
