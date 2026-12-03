import type { Metadata } from "next";
import Link from "next/link";

import { ProjectNameForm } from "@/components/project-name-form";
import { ProjectUsesForm } from "@/components/project-uses-form";
import { SettingRow, SettingsCard, SettingsPane } from "@/components/settings-card";
import { buttonVariants } from "@/components/ui/button";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "General · Settings" };

/** Settings → General: the project's name, where its portal is (changed in Domain), and what the team uses (Home follows it). */
export default async function GeneralSettingsPage(props: PageProps<"/app/[project]/settings/general">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.access): anyone else gets a 404, whatever the layout did.
  const [, { name, portalUrl: portal, uses }] = await Promise.all([trpc.settings.access({ project: slug }), trpc.project.get({ project: slug })]);
  const address = `${new URL(portal).host}${new URL(portal).pathname.replace(/\/$/, "")}`;
  return (
    <SettingsPane title="General">
      <SettingsCard>
        <ProjectNameForm projectSlug={slug} name={name} />
        <SettingRow
          label="Portal address"
          description={
            <a href={portal} target="_blank" rel="noreferrer" className="break-all underline underline-offset-4 hover:text-foreground">
              {address}
            </a>
          }
          inline
        >
          <Link href={`/app/${slug}/settings/domain`} aria-label="Change the portal address in Domain" className={buttonVariants({ variant: "outline", size: "sm" })}>
            Change
          </Link>
        </SettingRow>
        {/* Keyed by what's saved: saved again (here or in another tab), its boxes start from that. */}
        <ProjectUsesForm key={uses.join()} projectSlug={slug} uses={uses} />
      </SettingsCard>
    </SettingsPane>
  );
}
