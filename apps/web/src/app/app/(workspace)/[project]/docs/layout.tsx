import { prisma } from "@tuti/db";
import { notFound } from "next/navigation";

import { CollectionIcon } from "@/components/collection-icon";
import { githubConfig } from "@/lib/github";
import { isAdminRole } from "@/lib/roles";
import { DocsWorkspace } from "@/components/docs-tree";
import { InOrderProvider } from "@/components/trpc";
import { portalAddress } from "@/server/custom-domains";
import { accessChoices } from "@/server/docs-queries";
import { getMembership } from "@/server/membership";
import { restorableSince } from "@/server/operations/docs";
import { newCollectionParents, teamDocs, treeArticle } from "@/server/team-docs";

/** Every Docs page in the app: the docs as a tree beside it (see DocsWorkspace). */
export default async function TeamDocsLayout({ children, params }: LayoutProps<"/app/[project]/docs">) {
  const { project: slug } = await params;
  const membership = await getMembership(slug);
  if (!membership) {
    notFound();
  }
  const projectId = membership.project.id;
  const [docs, access, deleted] = await Promise.all([
    teamDocs(projectId),
    accessChoices(projectId),
    prisma.article.count({ where: { projectId, deletedAt: { gte: restorableSince() } } }),
  ]);
  return (
    // One queue for the docs pages' saves (useInOrder), in the order made: the tree's moves, the structure's forms and lists
    // (collections, tabs, their translations), an API reference's switches and settings, and an article's own actions
    // (its editor's Save, publish, delete, restore: server actions still). Not a spec's read (an API reference's sync, new
    // version or add): those can take long, so they have a queue of their own (useApiReferenceSaves).
    <InOrderProvider>
    <DocsWorkspace
      portal={await portalAddress(slug)}
      projectSlug={slug}
      tabs={docs.tabs.map((tab) => ({ slug: tab.slug, name: tab.name }))}
      collections={docs.collections.map((c) => ({
        slug: c.slug,
        name: c.name,
        parent: c.parent,
        tab: c.tab,
        icon: c.knownIcon ? <CollectionIcon name={c.icon} /> : null,
        articles: c.articles.map(treeArticle),
      }))}
      references={docs.references}
      uncollected={docs.uncollected.map(treeArticle)}
      access={access}
      parents={newCollectionParents(docs)}
      deleted={deleted}
      admin={isAdminRole(membership.role)}
      github={githubConfig() !== null}
    >
      {children}
    </DocsWorkspace>
    </InOrderProvider>
  );
}
