import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { AccessForm, DeleteTabButton, TabSettingsForm } from "@/components/docs";
import { TabContents } from "@/components/docs-article-rows";
import { AddContentMenu } from "@/components/docs-tree";
import { EmptyState } from "@/components/empty-state";
import { DocsPageHeader } from "@/components/docs-page-header";
import { FilterPills } from "@/components/filter-pills";
import { LabelTranslations } from "@/components/label-translations";
import { Card, CardContent } from "@/components/ui/card";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Help center" };

/** A tab's page in the app: what's in it (Content), who can read it (Access), and its name and landing page (Settings). */
export default async function TabPage(props: PageProps<"/app/[project]/help-center/tabs/[tab]">) {
  const [{ project: slug, tab: tabSlug }, { view }] = await Promise.all([props.params, props.searchParams]);
  const { moved, tab: page } = await (await serverCaller()).docs.tab({ project: slug, slug: tabSlug, settings: view === "settings" });
  if (!page) {
    // Renamed (here too, after saving its Settings): its page now. Deleted: the docs.
    redirect(moved?.to ? `/app/${slug}/help-center/tabs/${moved.to}` : `/app/${slug}/help-center`);
  }
  const { tab, first, contents } = page;
  const base = `/app/${slug}/help-center/tabs/${tab.slug}`;
  const shown = view === "settings" || view === "access" ? view : "content";

  return (
    <>
      <DocsPageHeader
        title={tab.name}
        // An article in no collection is on the first tab; on another, a new one starts in its first collection.
        actions={<AddContentMenu parent={null} tab={tab.slug} article={first ? null : (page.firstCollection ?? false)} />}
        more={
          // The first is the docs' home: another goes first before it can go.
          page.deletable && <DeleteTabButton projectSlug={slug} tab={tab} movesTo={page.movesTo} />
        }
        // `?view=settings` (the docs' home's "Tab settings") or `access` opens on that view.
        filters={<FilterPills label="Tab" items={["Content", "Access", "Settings"].map((name) => ({ title: name, href: name === "Content" ? base : `${base}?view=${name.toLowerCase()}` }))} />}
      />
      {/* The open view, named as its pill. */}
      <section aria-label={shown === "content" ? "Content" : shown === "access" ? "Access" : "Settings"}>
      {shown === "content" &&
        (contents.groups.length > 0 || contents.uncollected.length > 0 || contents.references.length > 0 ? (
          <TabContents projectSlug={slug} contents={contents} />
        ) : (
          <EmptyState title="Nothing in this tab yet" description="Add a collection or an API reference to it, or move a collection here in the tree." />
        ))}
      {shown === "access" && (
        <Card>
          <CardContent>
            <AccessForm
              projectSlug={slug}
              slug={tab.slug}
              path={first ? "/help" : `/help/${tab.slug}`}
              access={page.access}
              above=""
              level={tab}
            />
          </CardContent>
        </Card>
      )}
      {shown === "settings" && (
        <Card>
          <CardContent>
            <TabSettingsForm
              projectSlug={slug}
              home={first}
              tab={{
                ...tab,
                pages: page.pages,
              }}
            />
          </CardContent>
        </Card>
      )}
      {shown === "settings" && page.translations.length > 0 && (
        <div className="mt-7">
          <LabelTranslations
            kind="tab"
            projectSlug={slug}
            slug={tab.slug}
            defaultName={page.defaultName}
            translations={page.translations}
            ai={page.ai}
          />
        </div>
      )}
      </section>
    </>
  );
}
