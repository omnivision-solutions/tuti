import type { Metadata } from "next";
import Link from "@/components/link";

import { DeleteProject } from "@/components/delete-project";
import { ProductSwitches } from "@/components/product-switches";
import { ProjectNameForm } from "@/components/project-name-form";
import { SettingRow, SettingsCard, SettingsPane } from "@/components/settings-card";
import { buttonVariants } from "@/components/ui/button";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "General · Settings" };

/**
 * Settings → General: the products on and off, the project's name and where its portal is (changed in Address), and,
 * for owners, Delete project.
 */
export default async function GeneralSettingsPage(props: PageProps<"/app/[project]/settings/general">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.access): anyone else gets a 404, whatever the layout did.
  const [, { name, portalUrl: portal, products }, { projects }] = await Promise.all([
    trpc.settings.access({ project: slug }),
    trpc.project.get({ project: slug }),
    trpc.account.projects({}),
  ]);
  const owner = projects.some((project) => project.slug === slug && project.role === "OWNER");
  const address = `${new URL(portal).host}${new URL(portal).pathname.replace(/\/$/, "")}`;
  return (
    <SettingsPane title="General">
      <ProductSwitches projectSlug={slug} products={products} />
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
          <Link href={`/app/${slug}/settings/address`} aria-label="Change the portal address" className={buttonVariants({ variant: "outline", size: "sm" })}>
            Change
          </Link>
        </SettingRow>
      </SettingsCard>
      {owner && <DeleteProject projectSlug={slug} name={name} />}
    </SettingsPane>
  );
}
