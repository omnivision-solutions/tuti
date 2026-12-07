import { emailConfigured } from "@tuti/email";
import type { Metadata } from "next";

import { ExportSettings } from "@/components/export-settings";
import { SettingsPane } from "@/components/settings-card";
import { SetupImport } from "@/components/setup-import";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Import & export · Settings" };

/**
 * Settings → Import & export: the first run's import from another tool, any time (importing again brings only what's
 * new), and Export, a zip of the project with its last export's state.
 */
export default async function ImportSettingsPage(props: PageProps<"/app/[project]/settings/import-export">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (their access): anyone else gets a 404.
  const [{ mediaStorage }, { import: latest }, { export: latestExport }] = await Promise.all([
    trpc.settings.import({ project: slug }),
    trpc.imports.get({ project: slug }),
    trpc.exports.get({ project: slug }),
  ]);
  return (
    <SettingsPane title="Import & export" description="Bring your data from another tool, or take a copy of all of it.">
      <SetupImport projectSlug={slug} latest={latest} mediaStorage={mediaStorage} />
      <ExportSettings projectSlug={slug} latest={latestExport} mediaStorage={mediaStorage} email={emailConfigured()} />
    </SettingsPane>
  );
}
