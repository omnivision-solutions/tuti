"use client";

import Link from "@/components/link";
import { type ReactNode, useState } from "react";

import { LabelTranslationDialog, type LabelTranslationRow, shownWord } from "@/components/label-translations";
import { NOUN, type NavigationTranslationRow, type TextSet, TextTranslationDialog } from "@/components/navigation-translations";
import { SettingBlock, SettingsCard } from "@/components/settings-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const NAME: Record<TextSet | "docsHome", string> = { navigation: "Navigation", widget: "Widget", docsHome: "Help center home" };

/**
 * Settings → Languages → a language (docs/plan.md, ST11): every label of the team's in it, one row each for the
 * navigation's links, the widget's words and the help center home's title and subtitle (those with words of the team's),
 * each with its translation, Automatic or Edited, and Edit (Add where none is translated yet).
 */
export function LanguageLabels({
  projectSlug,
  defaultName,
  ai,
  navigation,
  widget,
  docsHome,
}: {
  projectSlug: string;
  /** The default language's own name ("English"). */
  defaultName: string;
  /** AI is on on this server: Keep up to date is offered. */
  ai: boolean;
  navigation: NavigationTranslationRow | null;
  widget: NavigationTranslationRow | null;
  /** With whether the team wrote a title and a subtitle (what readers see where it's not translated). */
  docsHome: (LabelTranslationRow & { own: { title: boolean; subtitle: boolean } }) | null;
}) {
  const none = !navigation && !widget && !docsHome;
  return (
    <SettingsCard title="Labels">
      {none ? (
        <SettingBlock>
          <p className="text-sm text-muted-foreground">No labels of your own yet</p>
        </SettingBlock>
      ) : (
        <ul aria-label="Labels" className="flex flex-col divide-y">
          {navigation && <TextsRow set="navigation" projectSlug={projectSlug} defaultName={defaultName} row={navigation} ai={ai} />}
          {widget && <TextsRow set="widget" projectSlug={projectSlug} defaultName={defaultName} row={widget} ai={ai} />}
          {docsHome && <DocsHomeRow projectSlug={projectSlug} defaultName={defaultName} row={docsHome} ai={ai} />}
        </ul>
      )}
    </SettingsCard>
  );
}

function TextsRow({ set, projectSlug, defaultName, row, ai }: { set: TextSet; projectSlug: string; defaultName: string; row: NavigationTranslationRow; ai: boolean }) {
  const [open, setOpen] = useState(false);
  const translated = row.texts.flatMap(({ translation }) => (translation ? [translation] : []));
  return (
    <Row
      name={NAME[set]}
      language={row.language}
      translated={translated.length > 0 && translated.join(" · ")}
      // Some as written: how many.
      note={translated.length > 0 && translated.length < row.texts.length && `${row.texts.length - translated.length} of ${row.texts.length} as written`}
      untranslated={`${row.keepUpToDate && ai ? "Being translated" : "Not translated"}: readers see the ${defaultName} ${NOUN[set]}`}
      keepUpToDate={row.keepUpToDate}
      onEdit={() => setOpen(true)}
    >
      <TextTranslationDialog set={set} projectSlug={projectSlug} row={row} ai={ai} title={`${NAME[set]} in ${row.native}`} open={open} onOpenChange={setOpen} />
    </Row>
  );
}

function DocsHomeRow({ projectSlug, defaultName, row, ai }: { projectSlug: string; defaultName: string; row: LabelTranslationRow & { own: { title: boolean; subtitle: boolean } }; ai: boolean }) {
  const [open, setOpen] = useState(false);
  const words = [row.name, row.description].filter(Boolean);
  return (
    <Row
      name={NAME.docsHome}
      language={row.language}
      // Translated once it has a title, even an empty one (a subtitle alone): as the help center home's card had it.
      translated={row.name !== null && (words.join(" · ") || "—")}
      untranslated={`${row.keepUpToDate && ai ? "Being translated" : "Not translated"}: readers see the ${defaultName} ${shownWord("docsHome", row.own)}`}
      keepUpToDate={row.keepUpToDate}
      onEdit={() => setOpen(true)}
    >
      <LabelTranslationDialog kind="docsHome" projectSlug={projectSlug} slug="" row={row} ai={ai} title={`${NAME.docsHome} in ${row.native}`} open={open} onOpenChange={setOpen} />
    </Row>
  );
}

/** A label's row: its name, its translation (or what readers see without one), Automatic or Edited, and Edit or Add. */
function Row({
  name,
  language,
  translated,
  note,
  untranslated,
  keepUpToDate,
  onEdit,
  children,
}: {
  name: string;
  language: string;
  translated: string | false;
  note?: string | false;
  untranslated: string;
  keepUpToDate: boolean;
  onEdit: () => void;
  children: ReactNode;
}) {
  const badge = (
    <Badge variant={keepUpToDate ? "soft" : "outline"} className="shrink-0">
      {keepUpToDate ? "Automatic" : "Edited"}
    </Badge>
  );
  return (
    <li className="flex items-center gap-3 px-4 py-3 @min-[34rem]/settings:px-5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-semibold">{name}</span>
        {translated ? (
          <>
            <span lang={language} className="text-sm break-words">
              {translated}
            </span>
            {note && <span className="text-xs text-muted-foreground">{note}</span>}
            {/* Under it on a narrow card (a phone), beside the button on a wide one. */}
            <span className="mt-1 self-start @min-[28rem]/settings:hidden">{badge}</span>
          </>
        ) : (
          <span className="text-xs text-muted-foreground">{untranslated}</span>
        )}
      </div>
      {translated && <span className="hidden @min-[28rem]/settings:inline-flex">{badge}</span>}
      <Button variant="outline" size="sm" aria-label={`${translated ? "Edit" : "Add"} ${name}`} onClick={onEdit}>
        {translated ? "Edit" : "Add"}
      </Button>
      {children}
    </li>
  );
}

/** On a page whose words Languages translates (Navigation, Widget, Help center home): where their translations are. */
export function TranslatedOnLanguages({ projectSlug }: { projectSlug: string }) {
  return (
    <p className="text-sm text-muted-foreground">
      Translations are on{" "}
      <Link href={`/app/${projectSlug}/settings/languages`} className="text-primary underline underline-offset-4">
        Languages
      </Link>
      .
    </p>
  );
}
