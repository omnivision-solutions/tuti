import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { aiEnabled, isLanguage, LANGUAGES } from "@tuti/shared";

import { LanguageLabels } from "@/components/language-labels";
import { SettingsPane } from "@/components/settings-card";
import { projectShell } from "@/lib/product-sections";
import { serverCaller } from "@/server/trpc/server";

export async function generateMetadata(props: PageProps<"/app/[project]/settings/languages/[language]">): Promise<Metadata> {
  const { language } = await props.params;
  return { title: `${isLanguage(language) ? LANGUAGES[language].native : "Language"} · Languages · Settings` };
}

/**
 * Settings → Languages → a language (docs/plan.md, ST11): every label of the team's in it in one list, the navigation's,
 * the widget's and the help center home's (each where the team wrote words of its own; without them readers see the
 * portal's, already in their language). Not one of the project's other languages: not found.
 */
export default async function LanguagePage(props: PageProps<"/app/[project]/settings/languages/[language]">) {
  const { project: slug, language: code } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.access): anyone else gets a 404.
  const [, saved, brand, navigation, widget, docsHome, shell] = await Promise.all([
    trpc.settings.access({ project: slug }),
    trpc.languages.get({ project: slug }),
    trpc.branding.get({ project: slug }),
    trpc.navigation.getTranslations({ project: slug }),
    trpc.widget.getTranslations({ project: slug }),
    trpc.docsHome.getTranslations({ project: slug }),
    projectShell(slug),
  ]);
  if (!isLanguage(code) || !saved.languages.some((language) => language.code === code)) {
    notFound();
  }
  const native = LANGUAGES[code].native;
  const texts = (rows: { language: string; texts: { text: string; translation: string | null }[]; keepUpToDate: boolean }[]) => {
    const row = rows.find((one) => one.language === code);
    return row && row.texts.length > 0 ? { ...row, native } : null;
  };
  const home = docsHome.translations.find((row) => row.language === code);
  const own = { title: brand.docsHome.title !== "", subtitle: brand.docsHome.subtitle !== "" };
  return (
    <SettingsPane title={native} description={`Your labels in ${native}.`} back={{ href: `/app/${slug}/settings/languages`, label: "Languages" }}>
      <LanguageLabels
        projectSlug={slug}
        defaultName={saved.default.name}
        ai={aiEnabled()}
        navigation={texts(navigation.translations)}
        widget={texts(widget.translations)}
        // Only with a title or subtitle of the team's, and while the project has its help center on.
        docsHome={home && (own.title || own.subtitle) && !shell?.productsOff.includes("HELP_CENTER") ? { language: code, native, name: home.title, description: home.subtitle, keepUpToDate: home.keepUpToDate, own } : null}
      />
    </SettingsPane>
  );
}
