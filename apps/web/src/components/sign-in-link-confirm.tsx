"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { SubmitButton } from "@/components/submit-button";
import { useTRPCClient } from "@/components/trpc";
import { usePortalHref } from "@/components/portal-base";

/**
 * The "Sign in" button on the page a sign-in link opens. After the action, the browser
 * loads the next page itself: a full load, so the portal's routes (not the app's) render
 * it, and with the new session. A call that fails (offline, the server) says so under the
 * button, which stays to try again: each failure anew (its own alert, so it's announced again).
 */
export function SignInLinkConfirm({ token, next }: { token: string; next: string }) {
  const trpc = useTRPCClient();
  const at = usePortalHref();
  const signIn = useTranslations("header")("signIn");
  const failed = useTranslations("auth")("signInFailed");
  // Failed tries so far: each one's alert is a new element (its key), not the last one left in place.
  const [failures, setFailures] = useState(0);
  return (
    <form
      className="flex w-full flex-col gap-3"
      action={async () => {
        let location: string;
        try {
          // The portal is this page's (the request's host): it signs in here.
          ({ location } = await trpc.signInLinks.confirm.mutate({ token, next }));
        } catch {
          setFailures((count) => count + 1);
          return;
        }
        window.location.assign(at(location));
      }}
    >
      <SubmitButton className="w-full">{signIn}</SubmitButton>
      {failures > 0 && (
        <p key={failures} role="alert" className="text-center text-sm text-destructive">
          {failed}
        </p>
      )}
    </form>
  );
}
