import type { Metadata } from "next";
import { aiEnabled, isLanguage, LANGUAGES } from "@tuti/shared";

import { PortalSettingsPane } from "@/components/portal-settings-pane";
import { DocsHomeSettings } from "@/components/docs-look-settings";
import { LabelTranslations } from "@/components/label-translations";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Docs home · Settings" };

/**
 * Settings → Portal → Docs home: the heading at the top of the docs' home, and its popular articles; with another language
 * and a title or subtitle of the team's, their Translations (docs/plan.md, Languages, L15: without them, readers see the
 * portal's own words, already in their language).
 */
export default async function DocsHomePage(props: PageProps<"/app/[project]/settings/docs-home">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.access): anyone else gets a 404.
  const [, brand, preview, languages, { translations }] = await Promise.all([
    trpc.settings.access({ project: slug }),
    trpc.branding.get({ project: slug }),
    trpc.customize.preview({ project: slug, path: "/docs" }),
    trpc.languages.get({ project: slug }),
    trpc.docsHome.getTranslations({ project: slug }),
  ]);
  const rows = translations.flatMap((row) => (isLanguage(row.language) ? [{ language: row.language, native: LANGUAGES[row.language].native, name: row.title, description: row.subtitle, keepUpToDate: row.keepUpToDate }] : []));
  const own = brand.docsHome.title !== "" || brand.docsHome.subtitle !== "";
  return (
    <PortalSettingsPane page="docs-home" preview={preview}>
      <div className="flex flex-col gap-4">
        <DocsHomeSettings projectSlug={slug} home={brand.docsHome} />
        {own && rows.length > 0 && <LabelTranslations kind="docsHome" projectSlug={slug} slug="" defaultName={languages.default.name} translations={rows} ai={aiEnabled()} own={{ title: brand.docsHome.title !== "", subtitle: brand.docsHome.subtitle !== "" }} />}
      </div>
    </PortalSettingsPane>
  );
}
