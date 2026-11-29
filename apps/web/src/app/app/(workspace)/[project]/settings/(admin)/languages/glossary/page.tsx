import type { Metadata } from "next";
import { isLanguage, LANGUAGES } from "@tuti/shared";

import { GlossarySettings } from "@/components/glossary-settings";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Glossary · Languages · Settings" };

/** Settings → Languages → Glossary (docs/plan.md, Languages, L12): terms never translated, or translated one way per language. */
export default async function GlossaryPage(props: PageProps<"/app/[project]/settings/languages/glossary">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.access): anyone else gets a 404.
  const [, glossary, saved] = await Promise.all([trpc.settings.access({ project: slug }), trpc.glossary.get({ project: slug }), trpc.languages.get({ project: slug })]);
  const languages = saved.languages.flatMap(({ code }) => (isLanguage(code) ? [{ code, native: LANGUAGES[code].native }] : []));
  return <GlossarySettings projectSlug={slug} languages={languages} {...glossary} />;
}
