import { CollectionIcon } from "@/components/collection-icon";
import { githubConfig } from "@/lib/github";
import { DocsWorkspace } from "@/components/docs-tree";
import { InOrderProvider } from "@/components/trpc";
import { requireProduct } from "@/lib/product-sections";
import { serverCaller } from "@/server/trpc/server";

/** Every Docs page in the app: the docs as a tree beside it (see DocsWorkspace); not found while the Help center is off (ST39). */
export default async function TeamDocsLayout({ children, params }: LayoutProps<"/app/[project]/help-center">) {
  const { project: slug } = await params;
  await requireProduct(slug, "HELP_CENTER");
  // The team's (others get a 404, someone signed out the sign-in page).
  const tree = await (await serverCaller()).docs.tree({ project: slug });
  return (
    // One queue for the docs pages' saves (useInOrder), in the order made: the tree's moves, the structure's forms and lists
    // (collections, tabs, their translations), an API reference's switches and settings, and an article's own actions
    // (its editor's Save, publish, delete, restore: server actions still). Not a spec's read (an API reference's sync, new
    // version or add): those can take long, so they have a queue of their own (useApiReferenceSaves).
    <InOrderProvider>
    <DocsWorkspace
      portal={tree.portal}
      projectSlug={slug}
      tabs={tree.tabs}
      collections={tree.collections.map(({ icon, knownIcon, ...c }) => ({ ...c, icon: knownIcon ? <CollectionIcon name={icon} /> : null }))}
      references={tree.references}
      uncollected={tree.uncollected}
      access={tree.access}
      parents={tree.parents}
      deleted={tree.deleted}
      admin={tree.admin}
      github={githubConfig() !== null}
    >
      {children}
    </DocsWorkspace>
    </InOrderProvider>
  );
}
