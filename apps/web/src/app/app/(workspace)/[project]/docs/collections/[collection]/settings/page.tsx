import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { CollectionSettingsForm, DeleteCollectionButton } from "@/components/docs";
import { LabelTranslations } from "@/components/label-translations";
import { CollectionHeader } from "@/components/docs-article-rows";
import { SettingRow, SettingsCard } from "@/components/settings-card";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Collection settings · Docs" };

/** A collection's settings, on one page: its name, icon, description and place, then who can read it, with one Save. */
export default async function CollectionSettingsPage(props: PageProps<"/app/[project]/docs/collections/[collection]/settings">) {
  const { project: slug, collection: collectionSlug } = await props.params;
  // The team's (others get a 404, someone signed out the sign-in page).
  const { moved, collection } = await (await serverCaller()).docs.collectionSettings({ project: slug, slug: collectionSlug });
  if (!collection) {
    // Renamed (here too, after saving its name): its settings now. Deleted: the docs.
    redirect(moved?.to ? `/app/${slug}/docs/collections/${moved.to}/settings` : `/app/${slug}/docs`);
  }
  return (
    <>
      <CollectionHeader
        projectSlug={slug}
        collection={{ slug: collection.slug, name: collection.name, description: collection.description, icon: collection.icon, knownIcon: collection.knownIcon }}
        hasChildren={collection.hasChildren}
        settings
      />
      {/* Settings' cards and rows (docs/design.md → Settings rows), in one centred column. */}
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-7">
        <CollectionSettingsForm
          projectSlug={slug}
          collection={{
            slug: collection.slug,
            name: collection.name,
            description: collection.description,
            parent: collection.parent,
            icon: collection.icon,
            knownIcon: collection.knownIcon,
          }}
          parents={collection.parents}
          access={collection.access}
          path={`/docs/${collection.slug}`}
          tab={collection.tab}
          tabName={collection.tabName}
          backHref={`/app/${slug}/docs/collections/${collection.slug}`}
          level={collection.level}
        />
        {collection.translations.length > 0 && (
          <LabelTranslations
            kind="collection"
            projectSlug={slug}
            slug={collection.slug}
            defaultName={collection.defaultName}
            translations={collection.translations}
            // Sample content is never translated: only the team's own there.
            ai={collection.ai}
          />
        )}
        <SettingsCard>
          <SettingRow inline label={<span className="text-destructive-foreground">Delete collection</span>} description="Its articles stay, without a collection.">
            <DeleteCollectionButton standalone projectSlug={slug} slug={collection.slug} name={collection.name} hasChildren={collection.hasChildren} />
          </SettingRow>
        </SettingsCard>
      </div>
    </>
  );
}
