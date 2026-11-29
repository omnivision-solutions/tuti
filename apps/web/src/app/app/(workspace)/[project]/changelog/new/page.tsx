import type { Metadata } from "next";

import { ChangelogForm, ChangelogSaveButton, ChangelogSaving } from "@/components/changelog";
import { PageActions } from "@/components/page-actions";
import { Pane, PaneBody, PaneHeader, PaneLayout } from "@/components/pane";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "New entry · Changelog" };

export default async function NewChangelogEntryPage(props: PageProps<"/app/[project]/changelog/new">) {
  const { project: slug } = await props.params;
  // The team's (others get a 404).
  const editor = await (await serverCaller()).changelog.newEntry({ project: slug });
  return (
    // Save draft in the pane's header (at the bottom of the screen on phones) submits the form below, and says when it's saving.
    <ChangelogSaving>
      <PaneLayout>
        <Pane aria-label="New changelog entry">
          <PaneHeader
            back={{ href: `/app/${slug}/changelog`, label: "All entries" }}
            titleInForm
            title="New changelog entry"
            actions={
              <PageActions pinned>
                <ChangelogSaveButton isNew />
              </PageActions>
            }
          />
          <PaneBody className="lg:[container-type:size] p-4 @min-[48rem]/app:px-8 @min-[48rem]/app:py-6">
            <ChangelogForm projectSlug={slug} entry={null} posts={[]} {...editor} />
          </PaneBody>
        </Pane>
      </PaneLayout>
    </ChangelogSaving>
  );
}
