import type { Metadata } from "next";
import { ChevronRightIcon } from "lucide-react";
import Link from "next/link";

import { AskingPropertySelect } from "@/components/asking-property-select";
import { GuestSettings } from "@/components/guest-settings";
import { SettingsCard, SettingsPane } from "@/components/settings-card";
import { plural } from "@/lib/format";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Feedback · Settings" };

/**
 * Settings → Feedback and changelog → Feedback: the way to its boards (Feedback → Boards), the property Feedback totals over
 * each post's voters, and guests and the hold for approval.
 */
export default async function FeedbackSettingsPage(props: PageProps<"/app/[project]/settings/feedback">) {
  const { project: slug } = await props.params;
  // Owners and admins only (settings.asking's access): anyone else gets a 404. Every board counts, one turned off too.
  const { property, properties, formats, boards, guests, moderation, holdComments, privatePortal } = await (await serverCaller()).settings.asking({ project: slug });
  return (
    <SettingsPane title="Feedback">
      <SettingsCard>
        <Link
          href={`/app/${slug}/feedback/boards`}
          className="flex w-full items-center gap-3 rounded-t-xl px-4 py-3.5 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @min-[34rem]/settings:px-5"
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="font-medium">Boards</span>
            <span className="text-sm text-muted-foreground">{plural(boards, "board")}</span>
          </span>
          <ChevronRightIcon aria-hidden className="size-4 text-muted-foreground" />
        </Link>
        <AskingPropertySelect projectSlug={slug} property={property} properties={properties} formats={formats} />
      </SettingsCard>
      <GuestSettings projectSlug={slug} values={{ guests, moderation, holdComments }} privatePortal={privatePortal} />
    </SettingsPane>
  );
}
