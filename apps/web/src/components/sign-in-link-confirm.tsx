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
 * button, which stays to try again.
 */
export function SignInLinkConfirm({ token, next }: { token: string; next: string }) {
  const trpc = useTRPCClient();
  const at = usePortalHref();
  const signIn = useTranslations("header")("signIn");
  const failed = useTranslations("auth")("signInFailed");
  const [error, setError] = useState(false);
  return (
    <form
      className="flex w-full flex-col gap-3"
      action={async () => {
        setError(false);
        let location: string;
        try {
          // The portal is this page's (the request's host): it signs in here.
          ({ location } = await trpc.signInLinks.confirm.mutate({ token, next }));
        } catch {
          setError(true);
          return;
        }
        window.location.assign(at(location));
      }}
    >
      <SubmitButton className="w-full">{signIn}</SubmitButton>
      <p role="alert" className="text-center text-sm text-destructive empty:hidden">
        {error ? failed : ""}
      </p>
    </form>
  );
}
