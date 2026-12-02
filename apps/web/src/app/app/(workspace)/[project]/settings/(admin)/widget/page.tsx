import type { Metadata } from "next";
import { aiEnabled, isLanguage, LANGUAGES } from "@tuti/shared";

import { CopyButton } from "@/components/copy-button";
import { PortalSettingsPane } from "@/components/portal-settings-pane";
import { MessagesOffNotice } from "@/components/inbox/messages-off";
import { NavigationTranslations } from "@/components/navigation-translations";
import { SettingBlock, SettingsCard } from "@/components/settings-card";
import { WidgetPreview } from "@/components/widget-preview";
import { WidgetSettings } from "@/components/widget-settings";
import { appUrl, portalUrl } from "@/lib/hosts";
import { upgradePrompt } from "@/lib/upgrade-prompt";
import { DEFAULT_WIDGET_COLOR } from "@/server/operations/widget";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Widget · Settings" };

/** Settings → Portal and widget → Widget: the launcher on the team's site and the panel's Home, beside the widget open on a stand-in for it. */
export default async function WidgetPage(props: PageProps<"/app/[project]/settings/widget">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.widget): anyone else gets a 404.
  const [widget, { defaultColor, served, launcherIcon, supportInbox }, languages, { translations }] = await Promise.all([
    trpc.widget.get({ project: slug }),
    trpc.settings.widget({ project: slug }),
    trpc.languages.get({ project: slug }),
    trpc.widget.getTranslations({ project: slug }),
  ]);
  // With another language and words of the team's in the panel: their Translations (docs/plan.md, Languages, L15).
  const rows = translations.flatMap((row) => (isLanguage(row.language) && row.texts.length > 0 ? [{ ...row, native: LANGUAGES[row.language].native }] : []));
  // Without a colour of its own, the launcher is the portal's accent (Settings → Branding), else the brand green: defaultColor.
  const color = widget.color ?? defaultColor;
  const script = `<script src="${appUrl().origin}/api/widget.js" data-project="${slug}" async></script>`;
  return (
    <PortalSettingsPane
      page="widget"
      preview={{
        custom: (
          <WidgetPreview src={`${portalUrl(slug)}/widget`} label={widget.label} color={color} position={widget.position} {...served} />
        ),
      }}
    >
      {!supportInbox && <MessagesOffNotice projectSlug={slug} admin />}
      <div className="flex flex-col gap-4">
        <SettingsCard title="Install">
          <SettingBlock className="gap-2">
            <code className="block rounded-lg bg-muted px-3 py-2 text-xs break-all">{script}</code>
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm text-muted-foreground">Paste before &lt;/body&gt;.</span>
              <CopyButton value={script} label="the widget's script tag" />
            </div>
          </SettingBlock>
        </SettingsCard>
        <WidgetSettings
          projectSlug={slug}
          label={widget.label}
          color={color}
          defaultColor={defaultColor}
          // The brand green kept as its own while it's the default anyway (picked while the accent was another colour) follows it.
          colorFollows={!widget.color || (widget.color === DEFAULT_WIDGET_COLOR && defaultColor === DEFAULT_WIDGET_COLOR)}
          defaultColorLabel={defaultColor !== DEFAULT_WIDGET_COLOR ? "Use the accent colour" : undefined}
          position={widget.position}
          links={widget.links}
          icon={widget.icon}
          iconImage={widget.iconImage}
          upgrade={launcherIcon ? null : upgradePrompt("launcherIcon", slug, true)}
          title={widget.title}
          greeting={widget.greeting}
          hidden={widget.hidden}
          onPortal={widget.onPortal}
          popup={widget.popup}
        />
        {rows.length > 0 && <NavigationTranslations set="widget" projectSlug={slug} defaultName={languages.default.name} translations={rows} ai={aiEnabled()} />}
      </div>
    </PortalSettingsPane>
  );
}
