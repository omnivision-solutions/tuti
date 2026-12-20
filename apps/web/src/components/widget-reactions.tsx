"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect, useState } from "react";

import { ChangelogReactions } from "@/components/changelog-reactions";
import { useWidgetSignIn } from "@/components/widget-feedback";
import type { Reaction, ReactionCounts } from "@/lib/reactions";
import { errorMessage, useTRPCClient, widgetCall } from "@/components/trpc";

/**
 * An entry's reactions in the widget's panel: for the portal's signed-in reader on its own site (whose
 * reactions the page rendered), else for whoever the customer's page signs in (Tuti.identify), whose are
 * asked for once their token is in; signed out, just the counts.
 */
export function WidgetReactions({
  projectSlug,
  slug,
  counts,
  reacted,
  portalSignedIn,
  pills,
}: {
  /** Small hairline pills (on Updates' latest card); "capsule": full size, edgeless till picked (an update open). */
  pills?: boolean | "capsule";
  projectSlug: string;
  /** The entry's slug (readers know it by it). */
  slug: string;
  counts: ReactionCounts;
  reacted: Reaction[];
  portalSignedIn: boolean;
}) {
  const { signedIn, pending, signingOut } = useWidgetSignIn(projectSlug, !portalSignedIn);
  const client = useTRPCClient();
  const router = useRouter();
  // While the page switches people or signs them out, nobody: never the last person's token.
  const token = pending || signingOut ? null : (signedIn?.token ?? null);
  const [total, setTotal] = useState(counts);
  // Whose reactions these are: anyone else's (signed out, or the page switched people) are the ones the page
  // rendered (none on a customer's site) until theirs are read, never the last person's.
  const [mine, setMine] = useState<{ for: string | null; reacted: Reaction[] }>({ for: null, reacted });
  // The page read again (a refresh, a tab shown from an older prefetch read again): its counts, and the portal reader's own.
  const [given, setGiven] = useState({ counts, reacted });
  if (given.counts !== counts || given.reacted !== reacted) {
    setGiven({ counts, reacted });
    setTotal(counts);
    setMine((m) => (m.for === null ? { for: null, reacted } : m));
  }
  const shown = mine.for === token ? mine.reacted : token ? [] : reacted;

  useEffect(() => {
    if (!token) {
      return;
    }
    let current = true;
    // As the person the token is for (changelog.myReactions).
    client.changelog.myReactions.query({ project: projectSlug, slug }, widgetCall(token)).then(
      ({ reactions: theirs }) => current && setMine({ for: token, reacted: theirs }),
      // Unread, they show none: reacting again saves the state wanted, so nothing's undone by mistake.
      () => current && setMine({ for: token, reacted: [] }),
    );
    return () => {
      current = false;
    };
  }, [client, projectSlug, token, slug]);

  return (
    <ChangelogReactions
      // Remounted per person, so one's optimistic state never shows as another's.
      key={token ?? "portal"}
      projectSlug={projectSlug}
      slug={slug}
      quiet={pills === true}
      pills={pills}
      counts={total}
      reacted={shown}
      // Theirs to give once theirs are read: a click before then would be counted against a list that's about to change.
      signedIn={portalSignedIn || (!!token && mine.for === token)}
      onReact={async (reaction, on) => {
        // As the widget's person (by their token), else the portal's session on its own site.
        let counts: ReactionCounts;
        try {
          ({ reactions: counts } = await client.changelog.react.mutate({ project: projectSlug, slug, reaction, reacted: on }, widgetCall(token)));
        } catch (error) {
          return { error: errorMessage(error) };
        }
        // With the save's end, so the optimistic +1 isn't applied again on top of the server's counts.
        startTransition(() => {
          setTotal(counts);
          // The panel's other copies of this update (Updates, prefetched; the update opened from Home) are read again.
          router.refresh();
          // Only while they're still who's here: a save that ends after the page switched people changes nobody's list.
          setMine((m) =>
            m.for !== token ? m : { for: token, reacted: on ? [...m.reacted.filter((r) => r !== reaction), reaction] : m.reacted.filter((r) => r !== reaction) },
          );
        });
        return {};
      }}
    />
  );
}
