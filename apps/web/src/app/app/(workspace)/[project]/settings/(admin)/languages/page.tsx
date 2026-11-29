import type { Metadata } from "next";
import { LANGUAGE_CODES, LANGUAGES, languageLimit, roomierPlan } from "@tuti/shared";

import { LanguageSettings } from "@/components/language-settings";
import { SettingsPane } from "@/components/settings-card";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Languages · Settings" };

/** Settings → Portal → Languages (docs/plan.md, Languages): the language the team writes in, and the others the portal is in. */
export default async function LanguagesPage(props: PageProps<"/app/[project]/settings/languages">) {
  const { project: slug } = await props.params;
  const { languages: saved, pages, glossaryTerms, plan, limit } = await (await serverCaller()).settings.languages({ project: slug });
  const full = limit !== null && 1 + saved.languages.length >= limit.languages;
  const billingHref = roomierPlan(plan, languageLimit) ? `/app/${slug}/settings/billing` : null;
  return (
    <SettingsPane title="Languages" description="Your portal, help center and changelog in more than one language">
      <LanguageSettings
        projectSlug={slug}
        defaultLanguage={saved.default.code}
        languages={saved.languages}
        offered={LANGUAGE_CODES.map((code) => ({ code, ...LANGUAGES[code] }))}
        pages={pages}
        upgrade={full ? { title: limit.full, billingHref, note: null } : null}
        // Past the limit (after a downgrade) only the oldest within it can be live: Go live on the rest offers the upgrade.
        pastLimit={limit === null ? [] : saved.languages.slice(Math.max(limit.languages - 1, 0)).map(({ code }) => code)}
        goLiveUpgrade={limit === null ? null : { title: limit.makeLive, billingHref, note: null }}
        glossaryTerms={glossaryTerms}
      />
    </SettingsPane>
  );
}
