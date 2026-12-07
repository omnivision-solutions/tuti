import type { Metadata } from "next";
import { aiEnabled, creditsEnabled, LANGUAGE_CODES, LANGUAGES, languageLimit, roomierPlan } from "@tuti/shared";

import { TranslationSettings } from "@/components/inbox/support-settings";
import { LanguageSettings } from "@/components/language-settings";
import { SettingsCard, SettingsPane } from "@/components/settings-card";
import { projectShell } from "@/lib/product-sections";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Languages · Settings" };

/**
 * Settings → Project → Languages (docs/plan.md, Languages; ST11): the language the team writes in, the others the portal is
 * in (each opening its labels' translations), and, while the project has an inbox, translating its conversations (L22)
 * and the team's language. The translation's level is on Tuti AI › General.
 */
export default async function LanguagesPage(props: PageProps<"/app/[project]/settings/languages">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  const [{ languages: saved, pages, glossaryTerms, plan, limit }, support, shell] = await Promise.all([
    trpc.settings.languages({ project: slug }),
    trpc.support.get({ project: slug }),
    projectShell(slug),
  ]);
  const full = limit !== null && 1 + saved.languages.length >= limit.languages;
  const billingHref = roomierPlan(plan, languageLimit) ? `/app/${slug}/settings/billing` : null;
  return (
    <SettingsPane title="Languages" description="The languages your portal is in, and your team's.">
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
      {!shell?.productsOff.includes("INBOX") && (
        <SettingsCard id="inbox" title="Inbox">
          {/* Remounted on the default language, which this page changes: with none picked, the team's follows it. Not on the
              team language itself, whose own save would remount it and drop keyboard focus. */}
          <TranslationSettings key={saved.default.code} projectSlug={slug} translate={support.translate} teamLanguage={support.teamLanguage} ai={aiEnabled()} credits={creditsEnabled()} />
        </SettingsCard>
      )}
    </SettingsPane>
  );
}
