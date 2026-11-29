"use client";

import { useSyncExternalStore, useTransition } from "react";
import { toast } from "sonner";

import { errorMessage, useTRPCClient } from "@/components/trpc";
import { Button } from "@/components/ui/button";

export function ContinueToPortalButton({
  projectSlug,
  state,
  redirectPath,
  name,
}: {
  projectSlug: string;
  state: string;
  redirectPath: string;
  name: string;
}) {
  const trpc = useTRPCClient();
  const [pending, startTransition] = useTransition();
  // Disabled until hydrated: a click before then would do nothing.
  const hydrated = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  return (
    <Button
      disabled={pending || !hydrated}
      onClick={() =>
        startTransition(async () => {
          try {
            // The portal's own address, with a one-time code for this account: it signs in there.
            const { location } = await trpc.portalHandoff.continue.mutate({ portal: projectSlug, state, redirect: redirectPath });
            window.location.assign(location);
          } catch (error) {
            toast.error(errorMessage(error));
          }
        })
      }
    >
      Continue as {name}
    </Button>
  );
}
