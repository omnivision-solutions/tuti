import { Analytics } from "@tuti/ui/analytics";
import { cookies } from "next/headers";

import { AppHeader } from "@/components/app-header";
import { AppWidget } from "@/components/app-widget";
import { AppShell } from "@/components/app-shell";
import { AppSidebar, AppTabBar } from "@/components/app-sidebar";
import { PendingInvitations } from "@/components/pending-invitations";
import { appWidgetProject } from "@/lib/app-portal";
import { DOCS_TREE_FOLDED_SCRIPT } from "@/lib/docs-tree-fold";
import { PANE_WIDTHS_SCRIPT } from "@/lib/pane-width";
import { LAST_PROJECT_COOKIE } from "@/lib/last-project";
import { serverCaller } from "@/server/trpc/server";

/**
 * Every /app page: signed in to the app only (signed out: the sign-in page; an account only a portal knows, a single
 * sign-on user's: not found), same sidebar shell (components/app-shell.tsx).
 */
export default async function AppLayout({ children }: LayoutProps<"/app">) {
  const caller = await serverCaller();
  const [{ user, projects }, { invitations }] = await Promise.all([caller.account.shell({}), caller.invitations.mine({})]);
  const cookieStore = await cookies();
  const lastSlug = cookieStore.get(LAST_PROJECT_COOKIE)?.value;
  const fallbackSlug = projects.find((p) => p.slug === lastSlug)?.slug ?? projects[0]?.slug ?? null;
  // Tuti's own widget (its help project's, on tuti.so), when the server names its project.
  const widgetProject = appWidgetProject();

  return (
    <AppShell
      defaultSidebarOpen={cookieStore.get("sidebar_state")?.value === "true"}
      sidebar={
        <>
          {/* Before any page shows: the docs tree folded where it was left folded (DocsTreeFold), on whichever app page
              the browser first opens, so going to Docs later finds it as it was. Pane widths are restored here too, and
              <html> marked for the app's own look (AppShell). */}
          <script dangerouslySetInnerHTML={{ __html: `document.documentElement.setAttribute("data-app-look","");${DOCS_TREE_FOLDED_SCRIPT}${PANE_WIDTHS_SCRIPT}` }} />
          <AppSidebar
            projects={projects}
            fallbackSlug={fallbackSlug}
            user={user}
          />
        </>
      }
      header={<AppHeader projects={projects} fallbackSlug={fallbackSlug} />}
      tabBar={<AppTabBar projects={projects} fallbackSlug={fallbackSlug} />}
      banners={
        <>
          <PendingInvitations invitations={invitations} />
        </>
      }
    >
      {children}
      {widgetProject && <AppWidget slug={widgetProject} />}
      <Analytics under="/app" />
    </AppShell>
  );
}
