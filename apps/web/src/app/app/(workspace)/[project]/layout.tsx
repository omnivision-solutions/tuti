import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";

import { AiPaused } from "@/components/ai-paused";
import { type CommandItem, CommandMenu } from "@/components/command-menu";
import { LiveRefresh } from "@/components/inbox/live-refresh";
import { TrialNotice } from "@/components/trial-notice";
import { pageTitle, templateText } from "@/lib/page-title";
import { settingsGroups } from "@/lib/settings-pages";
import { isAdminRole } from "@/lib/roles";
import { unlessForbidden } from "@/server/trpc/server";

/**
 * The project's frame (project.shell), read once a request: the tab's title and the layout share it. Off the team, null
 * (signed out: the sign-in page).
 */
const projectShell = cache((project: string) => unlessForbidden((caller) => caller.project.shell({ project })));

/** Tabs say the page, then the project ("Inbox · Acme"); nothing for someone off its team, whose page is a 404. */
export async function generateMetadata({ params }: LayoutProps<"/app/[project]">): Promise<Metadata> {
  const { project } = await params;
  const shell = await projectShell(project);
  return shell ? { title: { template: `%s · ${templateText(shell.name)}`, default: pageTitle(shell.name) } } : {};
}

/** Project pages are for the project's team only (the shell comes from /app); out of credits, or on a free trial, every page says so. */
export default async function ProjectLayout({ children, params }: LayoutProps<"/app/[project]">) {
  const { project } = await params;
  // Off the team: not found (signed out: the sign-in page).
  const shell = await projectShell(project);
  if (!shell) {
    notFound();
  }
  const { role, portalUrl, trial, paused } = shell;
  const admin = isAdminRole(role);
  const base = `/app/${project}`;
  // What ⌘K offers besides what it searches, in this order: the actions, this person's pages and settings.
  const commands: CommandItem[] = [
    { title: "New article", group: "Actions", section: "docs", href: `${base}/docs/new` },
    { title: "New changelog entry", group: "Actions", section: "changelog", href: `${base}/changelog/new` },
    // Posts are written on the portal, where users write theirs.
    { title: "New post (on your portal)", group: "Actions", section: "feedback", href: `${portalUrl}/feedback`, external: true },
    ...(
      [
        ["Home", "", "home"],
        ["Inbox", "/inbox", "inbox"],
        ["Feedback", "/feedback", "feedback"],
        ["Roadmap", "/feedback/roadmap", "roadmap"],
        ["Boards", "/feedback/boards", "boards"],
        ["Changelog", "/changelog", "changelog"],
        ["Docs", "/docs", "docs"],
        ["Autopilot", "/autopilot", "autopilot"],
        ["Users", "/users", "users"],
        ["Reporting", "/reporting", "reporting"],
      ] as const
    ).map(([title, path, section]) => ({ title, group: "Pages" as const, section, href: `${base}${path}` })),
    ...settingsGroups(project, admin).flatMap((group) => group.pages.map((page) => ({ title: page.title, group: "Settings" as const, section: "settings" as const, href: page.href }))),
  ];
  return (
    <>
      <CommandMenu projectSlug={project} items={commands} />
      {trial && <TrialNotice projectSlug={project} trial={{ endsAt: new Date(trial.endsAt), ended: trial.ended }} admin={admin} />}
      {paused && <AiPaused projectSlug={project} stops={paused} admin={admin} />}
      <LiveRefresh projectSlug={project} />
      {children}
    </>
  );
}
