"use client";

import { useEffect } from "react";

import { useTRPCClient } from "@/components/trpc";

/** Sent on the window once the visit is recorded: the header's "New" goes (useNewChangelog). */
export const CHANGELOG_SEEN = "tuti:changelog-seen";

/**
 * Where announcements are shown to someone signed in on the portal (its /changelog, the
 * widget's What's new on the portal's own site): they've seen them up to `at`, on every
 * device. The widget's script is told by WidgetUnread. From the page's script, so
 * prefetches and crawlers don't count.
 */
export function ChangelogSeen({ projectSlug, at, signedIn }: { projectSlug: string; at: string | null; signedIn: boolean }) {
  const client = useTRPCClient();
  useEffect(() => {
    if (at && signedIn) {
      // changelog.seen; it doesn't read the page again: a refresh landing while a slow device is still hydrating the page
      // made React render it again, every tag in its head twice. Refused or unreached: the "New" stays.
      client.changelog.seen.mutate({ project: projectSlug, at }).then(
        () => window.dispatchEvent(new Event(CHANGELOG_SEEN)),
        () => {},
      );
    }
  }, [client, projectSlug, at, signedIn]);
  return null;
}
