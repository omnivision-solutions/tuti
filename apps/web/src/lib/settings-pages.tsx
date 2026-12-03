import { BoxesIcon, CameraIcon, CodeXmlIcon, CreditCardIcon, DownloadIcon, GitPullRequestArrowIcon, GlobeIcon, InboxIcon, KeyRoundIcon, LanguagesIcon, LightbulbIcon, MessagesSquareIcon, PenLineIcon, PlugIcon, Settings2Icon, ShieldBanIcon, ShieldIcon, SparklesIcon, TablePropertiesIcon, TagIcon, UsersIcon, WorkflowIcon } from "lucide-react";
import type { ReactNode } from "react";
import { aiEnabled, codeChangesEnabled } from "@tuti/shared";

import { portalPage } from "@/lib/portal-pages";

export type SettingsGroup = { title: string; pages: { title: string; href: string; icon?: ReactNode }[] };

/**
 * Settings' menu, in groups: a setting lives under the product it changes, named as in the app's sidebar; what several
 * products share sits in the shared groups (Project, Users and access, Portal and widget, AI, Developers).
 * `admin`: owners and admins see every page, other team members Team & roles.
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
        { title: "Team & roles", href: at("team"), icon: <UsersIcon aria-hidden /> },
        { title: "Billing", href: at("billing"), icon: <CreditCardIcon aria-hidden /> },
        { title: "Import", href: at("import"), icon: <DownloadIcon aria-hidden /> },
      ],
    },
    {
      title: "Users and access",
      pages: [
        { title: "Access", href: at("access"), icon: <ShieldIcon aria-hidden /> },
        { title: "Single sign-on", href: at("sso"), icon: <KeyRoundIcon aria-hidden /> },
        { title: "User properties", href: at("properties"), icon: <TablePropertiesIcon aria-hidden /> },
        { title: "Groups", href: at("groups"), icon: <BoxesIcon aria-hidden /> },
      ],
    },
    {
      title: "Portal and widget",
      pages: [
        portal("branding"),
        portal("navigation"),
        portal("widget"),
        { title: "Domain", href: at("domain"), icon: <GlobeIcon aria-hidden /> },
        portal("seo"),
        { title: "Languages", href: at("languages"), icon: <LanguagesIcon aria-hidden /> },
        portal("custom-code"),
      ],
    },
    {
      title: "Inbox",
      pages: [
        { title: "Inbox and email", href: at("support"), icon: <InboxIcon aria-hidden /> },
        // Its AI model and instructions: only where the server has AI.
        ...(aiEnabled() ? [{ title: "AI replies", href: at("inbox-ai"), icon: <MessagesSquareIcon aria-hidden /> }] : []),
        { title: "Workflows", href: at("workflows"), icon: <WorkflowIcon aria-hidden /> },
        { title: "Spam", href: at("spam"), icon: <ShieldBanIcon aria-hidden /> },
      ],
    },
    {
      title: "Feedback and changelog",
      pages: [
        { title: "Feedback", href: at("feedback"), icon: <LightbulbIcon aria-hidden /> },
        { title: "Tags", href: at("tags"), icon: <TagIcon aria-hidden /> },
        { title: "Changelog", href: at("changelog"), icon: <PenLineIcon aria-hidden /> },
      ],
    },
    {
      title: "Docs",
      pages: [
        portal("docs-home"),
        portal("content-actions"),
        // How it answers can be set before the server has AI (as it could in Customize).
        { title: "AI answers", href: at("ai-answers"), icon: <SparklesIcon aria-hidden /> },
      ],
    },
    {
      title: "AI",
      pages: [
        // Analysing merged pull requests needs AI (codeChangesEnabled says).
        ...(codeChangesEnabled() ? [{ title: "Autopilot", href: at("autopilot"), icon: <GitPullRequestArrowIcon aria-hidden /> }] : []),
        // Its own key (Browser Use), not the AI provider's: the page says when this server has none.
        { title: "Screenshots", href: at("screenshots"), icon: <CameraIcon aria-hidden /> },
      ],
    },
    {
      title: "Developers",
      pages: [
        { title: "Integrations", href: at("integrations"), icon: <PlugIcon aria-hidden /> },
        { title: "API keys and webhooks", href: at("developers"), icon: <CodeXmlIcon aria-hidden /> },
      ],
    },
  ];
  return (admin ? groups : groups.map((group) => ({ ...group, pages: group.pages.filter((page) => page.href === at("team")) })))
    .filter((group) => group.pages.length > 0);
}
