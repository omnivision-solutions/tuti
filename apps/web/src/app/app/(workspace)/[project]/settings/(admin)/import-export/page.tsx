import type { Metadata } from "next";

import { SettingsPane } from "@/components/settings-card";
import { SetupImport } from "@/components/setup-import";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Import & export · Settings" };

/** Settings → Import & export: the first run's import from another tool, any time; importing again brings only what's new. */
export default async function ImportSettingsPage(props: PageProps<"/app/[project]/settings/import-export">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (their access): anyone else gets a 404.
  const [{ mediaStorage }, { import: latest }] = await Promise.all([trpc.settings.import({ project: slug }), trpc.imports.get({ project: slug })]);
  return (
    <SettingsPane title="Import & export">
      <SetupImport projectSlug={slug} latest={latest} mediaStorage={mediaStorage} />
    </SettingsPane>
  );
}
