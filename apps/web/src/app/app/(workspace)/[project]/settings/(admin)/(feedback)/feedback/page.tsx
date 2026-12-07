import type { Metadata } from "next";
import { ChevronRightIcon } from "lucide-react";
import Link from "next/link";

import { AskingPropertySelect } from "@/components/asking-property-select";
import { GuestSettings } from "@/components/guest-settings";
import { ProductStatus, type SetupStep, SetupSteps } from "@/components/product-setup";
import { SettingsCard, SettingsPane } from "@/components/settings-card";
import { plural } from "@/lib/format";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "General · Feedback · Settings" };

/**
 * Settings → Feedback › General: Feedback's status and setup steps, then posting and voting (the way to its boards,
 * Feedback → Boards, and guests), moderation (the hold for approval), and a post's value (the property Feedback totals
 * over each post's voters).
 */
export default async function FeedbackSettingsPage(props: PageProps<"/app/[project]/settings/feedback">) {
  const { project: slug } = await props.params;
  // Owners and admins only (settings.asking's access): anyone else gets a 404. Every board counts, one turned off too.
  const { property, properties, formats, boards, guests, moderation, holdComments, privatePortal, setup } = await (await serverCaller()).settings.asking({ project: slug });
  const at = (path: string) => `/app/${slug}/settings/${path}`;
  const steps: SetupStep[] = [
    { title: "Add the widget", description: "Collect feedback inside your app.", action: "Get snippet", href: at("widget"), done: setup.widget },
    { title: "Set up SSO", description: "Posts say who they're from.", action: "Set up", href: at("access-sign-in#sso"), done: setup.sso },
    ...(setup.github === null ? [] : [{ title: "Connect GitHub", description: "Posts update when you ship.", action: "Connect", href: at("integrations"), done: setup.github }]),
  ];
  return (
    <SettingsPane title="General" description="Who posts and votes, what waits for approval, and what a post is worth.">
      <ProductStatus product="Feedback">People post ideas and vote on your portal and in the widget.</ProductStatus>
      <SetupSteps steps={steps} />
      <GuestSettings projectSlug={slug} values={{ guests, moderation, holdComments }} privatePortal={privatePortal}>
        <Link
          href={`/app/${slug}/feedback/boards`}
          className="flex w-full items-center gap-3 rounded-t-xl px-4 py-3.5 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @min-[34rem]/settings:px-5"
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-sm font-semibold">Boards</span>
            <span className="text-xs text-muted-foreground">{plural(boards, "board")}</span>
          </span>
          <ChevronRightIcon aria-hidden className="size-4 text-muted-foreground" />
        </Link>
      </GuestSettings>
      <SettingsCard id="value" title="A post's value">
        <AskingPropertySelect projectSlug={slug} property={property} properties={properties} formats={formats} />
      </SettingsCard>
    </SettingsPane>
  );
}
