import { PreviewChoices } from "@/components/customize-shell";
import { PaneLayout, SectionGroup, SectionLink, SectionPane } from "@/components/pane";
import { SettingsGroups, SettingsSearch, SettingsSearchField, SettingsSearchResults } from "@/components/settings-pane";
import { isAdminRole } from "@/lib/roles";
import { settingsGroups } from "@/lib/settings-pages";
import { serverCaller } from "@/server/trpc/server";

/**
 * Settings: its pages in groups (`settingsGroups`: a setting under the product it changes) in the redesign's menu column
 * beside the page's own pane (`SettingsPane`, its group over its title). The pages about how the portal looks have a preview beside them (PORTAL_PAGES:
 * PreviewChoices keeps its size and mode from page to page). Team is every team member's (to see the team, or leave); the rest is
 * owners' and admins' (the `(admin)` group checks). A search over the menu (`SettingsSearch`) finds pages by their names,
 * their settings' and the words a team might use (`settingsGroups`'), among the pages the menu shows.
 */
export default async function SettingsLayout({ children, params }: LayoutProps<"/app/[project]/settings">) {
  const { project: slug } = await params;
  // The team's only: anyone else gets a 404 (serverCaller).
  const { role } = await (await serverCaller()).settings.role({ project: slug });
  const groups = settingsGroups(slug, isAdminRole(role));
  return (
    <PaneLayout>
      <SettingsSearch groups={groups}>
        <SectionPane title="Settings" paper search={<SettingsSearchField />}>
          <SettingsSearchResults>
            {groups.map((group) => (
              <SectionGroup key={group.title} label={group.title}>
                {group.pages.map((page) => (
                  <SectionLink key={page.href} href={page.href}>
                    {page.title}
                  </SectionLink>
                ))}
              </SectionGroup>
            ))}
          </SettingsSearchResults>
        </SectionPane>
      </SettingsSearch>
      <SettingsGroups groups={groups.map((group) => ({ title: group.title, hrefs: group.pages.map((page) => page.href) }))}>
        <PreviewChoices>{children}</PreviewChoices>
      </SettingsGroups>
    </PaneLayout>
  );
}
