import type { Product } from "@tuti/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { AiPaused } from "@/components/ai-paused";
import { type CommandItem, CommandMenu } from "@/components/command-menu";
import { LiveRefresh } from "@/components/inbox/live-refresh";
import { TrialNotice } from "@/components/trial-notice";
import { pageTitle, templateText } from "@/lib/page-title";
import { settingsGroups } from "@/lib/settings-pages";
import { isAdminRole } from "@/lib/roles";
import { projectShell } from "@/lib/product-sections";
import { heardBefore } from "@/server/trpc/server";

/** ⌘K's pages and actions that are a product's: they go while it's off (docs/plan.md, ST39). */
const PRODUCT_OF: Partial<Record<CommandItem["section"], Product>> = {
  inbox: "INBOX",
  feedback: "FEEDBACK",
  roadmap: "FEEDBACK",
  boards: "FEEDBACK",
  changelog: "CHANGELOG",
  docs: "HELP_CENTER",
};

/** Tabs say the page, then the project ("Inbox · Acme"); nothing for someone off its team, whose page is a 404. */
export async function generateMetadata({ params }: LayoutProps<"/app/[project]">): Promise<Metadata> {
  const { project } = await params;
  const shell = await projectShell(project);
  return shell ? { title: { template: `%s · ${templateText(shell.name)}`, default: pageTitle(shell.name) } } : {};
}

/** Project pages are for the project's team only (the shell comes from /app); out of credits, or on a free trial, every page says so. */
export default async function ProjectLayout({ children, params }: LayoutProps<"/app/[project]">) {
  const heard = heardBefore();
  const { project } = await params;
  // Off the team: not found (signed out: the sign-in page).
  const shell = await projectShell(project);
  if (!shell) {
    notFound();
  }
  const { role, portalUrl, trial, paused, productsOff } = shell;
  const admin = isAdminRole(role);
  const base = `/app/${project}`;
  // What ⌘K offers besides what it searches, in this order: the actions, this person's pages and settings; none of an off product's.
  const offered: CommandItem[] = [
    { title: "New article", group: "Actions", section: "docs", href: `${base}/help-center/new` },
    { title: "New changelog entry", group: "Actions", section: "changelog", href: `${base}/changelog/new` },
    // Posts are written on the portal, where users write theirs.
    { title: "New post", group: "Actions", section: "feedback", href: `${portalUrl}/feedback`, external: true },
    ...(
      [
        ["Home", "", "home"],
        ["Inbox", "/inbox", "inbox"],
        ["Feedback", "/feedback", "feedback"],
        ["Roadmap", "/feedback/roadmap", "roadmap"],
        ["Boards", "/feedback/boards", "boards"],
        ["Changelog", "/changelog", "changelog"],
        ["Help center", "/help-center", "docs"],
        ["Code changes", "/code-changes", "autopilot"],
        ["Users", "/users", "users"],
        ["Reporting", "/reporting", "reporting"],
      ] as const
    ).map(([title, path, section]) => ({ title, group: "Pages" as const, section, href: `${base}${path}` })),
    ...settingsGroups(project, admin, productsOff).flatMap((group) => group.pages.flatMap((page) => {
      // Settings on a page of their own under this one (the spam filter's, under Workflows): an item of their own, named by the first.
      const under = Map.groupBy(page.settings.filter((setting) => setting.href), (setting) => setting.href!);
      return [
        {
          // Several groups have a General: each named by its group, so ⌘K tells them apart.
          title: page.title === "General" ? `${group.title} › General` : page.title,
          group: "Settings" as const, section: "settings" as const, href: page.href, settings: page.settings.filter((setting) => !setting.href).map((setting) => setting.name) },
        ...[...under].map(([href, [first, ...rest]]) => ({ title: first!.name, group: "Settings" as const, section: "settings" as const, href, settings: rest.map((setting) => setting.name) })),
      ];
    })),
  ];
  const commands = offered.filter((command) => {
    const product = PRODUCT_OF[command.section];
    return !product || !productsOff.includes(product);
  });
  return (
    <>
      <CommandMenu projectSlug={project} items={commands} />
      {trial && <TrialNotice projectSlug={project} trial={{ endsAt: new Date(trial.endsAt), ended: trial.ended }} admin={admin} />}
      {paused && <AiPaused projectSlug={project} stops={paused} admin={admin} />}
      <LiveRefresh projectSlug={project} heard={heard} />
      {children}
    </>
  );
}
