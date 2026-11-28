import type { Metadata } from "next";

import { SettingsPane } from "@/components/settings-card";
import { SetupImport } from "@/components/setup-import";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Import · Settings" };

/** Settings → Import: the first run's import from another tool, any time; importing again brings only what's new. */
export default async function ImportSettingsPage(props: PageProps<"/app/[project]/settings/import">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (their access): anyone else gets a 404.
  const [{ mediaStorage, boardsNotes }, { import: latest }] = await Promise.all([trpc.settings.import({ project: slug }), trpc.imports.get({ project: slug })]);
  return (
    <SettingsPane title="Import" description="Run it again any time: only what's new comes across">
      <SetupImport projectSlug={slug} latest={latest} mediaStorage={mediaStorage} boardsNotes={boardsNotes} />
    </SettingsPane>
  );
}
