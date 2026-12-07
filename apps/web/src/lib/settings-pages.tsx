import { BoxesIcon, CameraIcon, CodeXmlIcon, CreditCardIcon, DownloadIcon, GitPullRequestArrowIcon, GlobeIcon, InboxIcon, KeyRoundIcon, LanguagesIcon, LightbulbIcon, MessagesSquareIcon, PenLineIcon, PlugIcon, Settings2Icon, ShieldBanIcon, ShieldIcon, SparklesIcon, TablePropertiesIcon, TagIcon, UsersIcon, WorkflowIcon } from "lucide-react";
import type { ReactNode } from "react";
import { aiEnabled, codeChangesEnabled } from "@tuti/shared";

import { portalPage } from "@/lib/portal-pages";

export type SettingsGroup = { title: string; pages: { title: string; href: string; icon?: ReactNode }[] };

/**
 * Settings' menu, in groups (docs/plan.md, Settings, renamed and regrouped): Project, then each product (Portal & widget,
 * Inbox, Feedback, Changelog, Help center), then Tuti AI and Connections. A page that will merge into another sits in that
 * page's group until it does. `admin`: owners and admins see every page, other team members Team.
 */
export function settingsGroups(slug: string, admin: boolean): SettingsGroup[] {
  const at = (path: string) => `/app/${slug}/settings/${path}`;
  // A page with a preview beside it (PORTAL_PAGES): its title and icon are its own there.
  const portal = (page: string) => {
    const { title, icon: Icon } = portalPage(page);
    return { title, href: at(page), icon: <Icon aria-hidden /> };
  };
  const groups: SettingsGroup[] = [
    {
      title: "Project",
      pages: [
        { title: "General", href: at("general"), icon: <Settings2Icon aria-hidden /> },
        { title: "Team", href: at("team"), icon: <UsersIcon aria-hidden /> },
        { title: "Billing", href: at("billing"), icon: <CreditCardIcon aria-hidden /> },
        { title: "Languages", href: at("languages"), icon: <LanguagesIcon aria-hidden /> },
        { title: "User properties", href: at("properties"), icon: <TablePropertiesIcon aria-hidden /> },
        { title: "Groups", href: at("groups"), icon: <BoxesIcon aria-hidden /> },
      ],
    },
    {
      title: "Portal & widget",
      pages: [
        portal("branding"),
        portal("seo"),
        portal("custom-code"),
        portal("navigation"),
        portal("widget"),
        { title: "Address", href: at("address"), icon: <GlobeIcon aria-hidden /> },
        { title: "Access", href: at("access"), icon: <ShieldIcon aria-hidden /> },
        { title: "Single sign-on", href: at("sso"), icon: <KeyRoundIcon aria-hidden /> },
      ],
    },
    {
      title: "Inbox",
      pages: [
        { title: "Inbox and email", href: at("support"), icon: <InboxIcon aria-hidden /> },
        { title: "Workflows", href: at("workflows"), icon: <WorkflowIcon aria-hidden /> },
        { title: "Spam", href: at("spam"), icon: <ShieldBanIcon aria-hidden /> },
      ],
    },
    {
      title: "Feedback",
      pages: [
        { title: "Feedback", href: at("feedback"), icon: <LightbulbIcon aria-hidden /> },
        { title: "Tags", href: at("tags"), icon: <TagIcon aria-hidden /> },
      ],
    },
    { title: "Changelog", pages: [{ title: "Changelog", href: at("changelog"), icon: <PenLineIcon aria-hidden /> }] },
    { title: "Help center", pages: [portal("docs-home"), portal("content-actions")] },
    {
      title: "Tuti AI",
      pages: [
        // The inbox's AI model and instructions: only where the server has AI.
        ...(aiEnabled() ? [{ title: "AI replies", href: at("inbox-ai"), icon: <MessagesSquareIcon aria-hidden /> }] : []),
        // How it answers can be set before the server has AI (as it could in Customize).
        { title: "AI answers", href: at("ai-answers"), icon: <SparklesIcon aria-hidden /> },
        // Analysing merged pull requests needs AI (codeChangesEnabled says).
        ...(codeChangesEnabled() ? [{ title: "Code changes", href: at("code-changes"), icon: <GitPullRequestArrowIcon aria-hidden /> }] : []),
        // Its own key (Browser Use), not the AI provider's: the page says when this server has none.
        { title: "Screenshots", href: at("screenshots"), icon: <CameraIcon aria-hidden /> },
      ],
    },
    {
      title: "Connections",
      pages: [
        { title: "Integrations", href: at("integrations"), icon: <PlugIcon aria-hidden /> },
        { title: "MCP & API", href: at("mcp-api"), icon: <CodeXmlIcon aria-hidden /> },
        { title: "Import & export", href: at("import-export"), icon: <DownloadIcon aria-hidden /> },
      ],
    },
  ];
  return (admin ? groups : groups.map((group) => ({ ...group, pages: group.pages.filter((page) => page.href === at("team")) })))
    .filter((group) => group.pages.length > 0);
}
