"use client";

import { type Language, LANGUAGES } from "@tuti/shared/languages";
import type { Messages } from "@tuti/shared/messages";
import english from "@tuti/shared/messages/en.json";
import { CheckIcon, ChevronDownIcon, GlobeIcon } from "lucide-react";
import { NextIntlClientProvider, useTranslations } from "next-intl";
import { useTransition } from "react";
import { toast } from "sonner";

import { useAddressIn, usePortalPath } from "@/components/portal-base";
import { TeamLanguageContext } from "@/components/portal-look";
import { isPortalPath, languagePrefix } from "@/lib/language-addresses";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { refusalOr, useTRPCClient } from "@/components/trpc";

declare module "next-intl" {
  interface AppConfig {
    Locale: Language;
    Messages: Messages;
  }
}

/**
 * A page's language and its messages. English's are in the script, which browsers keep: passed as a prop, they'd be written
 * into every page's HTML, redirects' too. Any other language must bring its own, or its page would silently read in English.
 */
type PageMessages = { language: "en"; messages?: undefined } | { language: Exclude<Language, "en">; messages: Messages };

/**
 * The portal's own text in the reader's language (next-intl, without its routing: proxy.ts routes), for its client components,
 * and `teamLanguage`, the project's default: what the team's own words are in (useTeamLanguage).
 */
export function PortalIntl({ language, teamLanguage, messages = english, children }: PageMessages & { teamLanguage: Language; children: React.ReactNode }) {
  return (
    // A time zone for what formats dates on the server and in the browser alike: none is shown in the reader's own yet.
    <NextIntlClientProvider locale={language} messages={messages} timeZone="UTC">
      <TeamLanguageContext.Provider value={teamLanguage}>{children}</TeamLanguageContext.Provider>
    </NextIntlClientProvider>
  );
}

/**
 * Reads the portal in `code`: kept by readerLanguage.choose (this browser's and a signed-in reader's language, for emails and
 * "Send visitors to their language"), then the same page at that language's address. `languages`: the default one first.
 */
function useChooseLanguage(languages: Language[], current: Language) {
  const addressIn = useAddressIn();
  const path = usePortalPath();
  const client = useTRPCClient();
  const t = useTranslations("header");
  const [pending, startTransition] = useTransition();
  const choose = (code: Language) =>
    startTransition(async () => {
      // The same page there: an article's at its own slug in that language.
      let there: string | undefined;
      try {
        there = (await client.readerLanguage.choose.mutate({ code, at: { from: current, path } })).path ?? undefined;
      } catch (error) {
        // A refusal says why; anything else (a 500, offline) in the page's language.
        toast.error(refusalOr(error, t("languageFailed")));
        return;
      }
      // A full load: both addresses are one route to Next.js's router, which would keep the layout (the header's language) as it was.
      // Only a path of the portal's own: anything else (never sent, but it came over the network) is the language's home.
      const page = there === undefined ? undefined : isPortalPath(there) ? there : "/";
      window.location.assign(addressIn(code === languages[0] ? "" : languagePrefix(code), page));
    });
  return { choose, pending };
}

/**
 * The header's language switcher (docs/plan.md, Languages: "Portal header"): "🌐 Deutsch ▾", a menu of the live languages by
 * their own names (each in its own `lang`), the current one ticked. Shown with more than one language, from tablets up; on
 * phones they're in the header's menu (LanguageList).
 */
export function LanguageSwitcher({ languages, current }: { languages: Language[]; current: Language }) {
  const t = useTranslations("header");
  const { choose, pending } = useChooseLanguage(languages, current);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        // In the page's language (its name is the messages'). Focusable while it saves, so focus stays on it.
        render={<Button variant="ghost" size="sm" className="max-sm:hidden" lang={current} disabled={pending} focusableWhenDisabled aria-label={t("language", { language: LANGUAGES[current].native })} />}
      >
        <GlobeIcon aria-hidden="true" />
        {LANGUAGES[current].native}
        <ChevronDownIcon aria-hidden="true" className="opacity-60" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-40">
        <DropdownMenuRadioGroup value={current} onValueChange={(code: Language) => code !== current && choose(code)}>
          {languages.map((code) => (
            <DropdownMenuRadioItem key={code} value={code} lang={code} closeOnClick>
              {LANGUAGES[code].native}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The languages in the header's menu on phones, where the header has no room for its switcher. */
export function LanguageList({ languages, current }: { languages: Language[]; current: Language }) {
  const t = useTranslations("header");
  const { choose, pending } = useChooseLanguage(languages, current);
  return (
    <div role="group" lang={current} aria-label={t("languages")} className="flex flex-col gap-0.5 border-b px-4 py-4 sm:hidden">
      <p aria-hidden="true" className="flex items-center gap-2 px-2 py-1 font-heading font-semibold">
        <GlobeIcon className="size-4" />
        {t("languages")}
      </p>
      {languages.map((code) => (
        <button
          key={code}
          type="button"
          lang={code}
          aria-pressed={code === current}
          // Not disabled while it saves: the button pressed keeps focus.
          aria-disabled={pending || undefined}
          onClick={() => !pending && code !== current && choose(code)}
          className="flex items-center justify-between rounded-md px-2 py-2 text-left text-base text-muted-foreground hover:text-foreground aria-pressed:font-medium aria-pressed:text-foreground"
        >
          {LANGUAGES[code].native}
          {code === current && <CheckIcon aria-hidden="true" className="size-4" />}
        </button>
      ))}
    </div>
  );
}
