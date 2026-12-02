import { PreviewChoices } from "@/components/customize-shell";
import { PaneLayout, SectionGroup, SectionLink, SectionPane } from "@/components/pane";
import { isAdminRole } from "@/lib/roles";
import { settingsGroups } from "@/lib/settings-pages";
import { serverCaller } from "@/server/trpc/server";

/**
 * Settings: its pages in groups (`settingsGroups`: a setting under the product it changes) in a section pane beside
 * the page's own pane (`SettingsPane`). The pages about how the portal looks have a preview beside them (PORTAL_PAGES:
 * PreviewChoices keeps its size and mode from page to page). Team & roles is every team member's (to see the team, or leave); the rest is
 * owners' and admins' (the `(admin)` group checks).
 */
export default async function SettingsLayout({ children, params }: LayoutProps<"/app/[project]/settings">) {
  const { project: slug } = await params;
  // The team's only: anyone else gets a 404 (serverCaller).
  const { role } = await (await serverCaller()).settings.role({ project: slug });
  return (
    <PaneLayout>
      <SectionPane title="Settings">
        {settingsGroups(slug, isAdminRole(role)).map((group) => (
          <SectionGroup key={group.title} label={group.title}>
            {group.pages.map((page) => (
              <SectionLink key={page.href} href={page.href} icon={page.icon}>
                {page.title}
              </SectionLink>
            ))}
          </SectionGroup>
        ))}
      </SectionPane>
      <PreviewChoices>{children}</PreviewChoices>
    </PaneLayout>
  );
}
