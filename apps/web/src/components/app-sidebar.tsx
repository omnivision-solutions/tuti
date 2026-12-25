"use client";

import type { Product, TeamRole } from "@tuti/db";
import {
  ChevronsUpDownIcon,
  BookOpenIcon,
  ChartColumnIcon,
  ContactRoundIcon,
  ExternalLinkIcon,
  GitPullRequestIcon,
  HouseIcon,
  InboxIcon,
  LayoutGridIcon,
  type LucideIcon,
  LogOutIcon,
  MapIcon,
  MegaphoneIcon,
  LightbulbIcon,
  MonitorIcon,
  MoonIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SunIcon,
  TicketIcon,
  UserIcon,
} from "lucide-react";
import Link from "next/link";
import { useParams, usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { OPEN_COMMAND_MENU } from "@/lib/command-menu-event";
import { authClient } from "@/lib/auth-client";
import { useShortcutLabel } from "@/lib/shortcut-keys";
import { cn } from "@/lib/utils";
import { THEME_DEFAULT_KEY } from "@/lib/portal-look";

export type ProjectSummary = {
  slug: string;
  name: string;
  role: TeamRole;
  portalUrl: string;
  /** Its logo from Customize → Branding (one for dark mode too), or its favicon where the logo is wide; else its initial shows. */
  logo: string | null;
  logoDark: string | null;
  openConversations: number;
  /** Posts waiting for triage (Open). */
  toTriage: number;
  /** Code changes with updates waiting for the team. */
  changesWaiting: number;
  /** The products it has off: their sections go (docs/plan.md, ST39). */
  productsOff: Product[];
};

/** Shared by every /app page. The current project comes from the URL, else the last one opened. */
export function AppSidebar({
  projects,
  fallbackSlug,
  user,
}: {
  projects: ProjectSummary[];
  fallbackSlug: string | null;
  /** `licenses`: they hold plan licenses (Licenses, in their menu). */
  user: { name: string; email: string; image: string | null; licenses?: boolean };
}) {
  const pathname = usePathname();
  const current = useCurrentProject(projects, fallbackSlug);
  const onProject = Boolean(useParams<{ project?: string }>().project);
  const { setOpenMobile } = useSidebar();
  // On phones it's a menu over the page: a new page closes it.
  useEffect(() => setOpenMobile(false), [pathname, setOpenMobile]);
  useOpenCountInTitle(current?.openConversations ?? 0);
  const nav = current ? projectNav(current) : [];
  const active = activeItem(nav, pathname);

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <div className="flex min-w-0 items-center gap-1 group-data-[collapsible=icon]:flex-col">
          <div className="min-w-0 flex-1 group-data-[collapsible=icon]:w-full">
            <ProjectSwitcher projects={projects} current={current} />
          </div>
          <SidebarTrigger title="Toggle Sidebar" className="hidden shrink-0 md:inline-flex group-data-[collapsible=icon]:order-first" />
        </div>
        {/* On a project's pages, where ⌘K is (not Account settings or New project). */}
        {onProject && <SearchButton />}
      </SidebarHeader>
      <SidebarContent>
        {nav.map((group, i) => (
          // Each group under the one before, a line between them (no gap down to the last).
          <SidebarGroup key={i} className={cn(i > 0 && "border-t border-sidebar-border/70")}>
            <SidebarGroupContent>
              <SidebarMenu>
                {group.map((item) => (
                  <SidebarMenuItem key={item.href}>
                    <SidebarMenuButton
                      isActive={item === active}
                      tooltip={item.title}
                      // Its count is read with it ("Feedback, 2 to triage").
                      render={<Link href={item.href} aria-describedby={item.badge ? countId(item.title) : undefined} />}
                    >
                      <item.icon />
                      <span>{item.title}</span>
                    </SidebarMenuButton>
                    {!!item.badge && (
                      <SidebarMenuBadge
                        id={countId(item.title)}
                        // Collapsed to icons, still shown: on the icon's corner, cut out of it by a ring of the rail's colour (also on the open page,
                        // whose pill it hangs half outside).
                        className={cn(
                          COUNT,
                          "group-data-[collapsible=icon]:top-0! group-data-[collapsible=icon]:-right-2 group-data-[collapsible=icon]:flex group-data-[collapsible=icon]:ring-2 group-data-[collapsible=icon]:ring-sidebar",
                          countColour(item.badge),
                        )}
                      >
                        <NavCount badge={item.badge} />
                      </SidebarMenuBadge>
                    )}
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarFooter>
        <NavUser user={user} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

/**
 * The closest match is the current page: Roadmap, not Feedback, on /feedback/roadmap. A page inside a part (a post, an
 * article, a changelog entry) keeps its part marked.
 */
function activeItem(nav: NavItem[][], pathname: string) {
  return nav
    .flat()
    .filter((item) => pathname === item.href || (!!item.section && pathname.startsWith(`${item.href}/`)) || (!!item.also && pathname.startsWith(`${item.also}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0];
}

/** The phone tab bar's parts, the rest under More (the sidebar's menu). */
const TABS = ["Home", "Inbox", "Feedback", "Code changes"];

/**
 * The phone tab bar on this page, on a part's lists only (Feedback's posts, its boards, the Roadmap): a page of one
 * thing (a post, a conversation, an article, its history: the route's `params` name it; a post open beside Feedback's
 * list says so itself, HidesTabBar), a new one, and a setting have the screen to themselves and their way back; Docs has none.
 * `open`: its part's tab (Feedback on the Roadmap); none for More's.
 */
export function phoneTabs(project: ProjectSummary, pathname: string, params: Record<string, unknown>) {
  const nav = projectNav(project);
  const active = activeItem(nav, pathname);
  if (!active) {
    return null;
  }
  // The routes past the project's own address (`/app/<project>`), so a slug the team picks ("settings") is never taken
  // for one. A page of one thing (a post, a conversation, an article, its history) has its id in `params`.
  const route = pathname.slice(`/app/${project.slug}`.length);
  const onePage =
    ["number", "id", "slug", "user"].some((key) => key in params) ||
    route === "/changelog/new" ||
    // Docs has its own phone navigation, and its workspace is the window's height, scrolling inside (DocsWorkspace).
    /^\/help-center(\/|$)/.test(route) ||
    /^\/settings\/./.test(route);
  if (onePage) {
    return null;
  }
  const tabs = nav.flat().filter((item) => TABS.includes(item.title));
  return { tabs, open: tabs.find((item) => item === active || (item.section && active.href.startsWith(`${item.href}/`))) };
}

/**
 * A page of one thing that has no route of its own says so while it's open (a post beside Feedback's list, `?post=`),
 * rather than the shell reading the query string. TabBarScope holds it for the shell (AppShell).
 */
const TabBarHidden = createContext<{ hidden: boolean; hide: (hidden: boolean) => void }>({ hidden: false, hide: () => {} });

export function TabBarScope({ children }: { children: ReactNode }) {
  const [hidden, hide] = useState(false);
  return <TabBarHidden value={{ hidden, hide }}>{children}</TabBarHidden>;
}

export function HidesTabBar() {
  const { hide } = useContext(TabBarHidden);
  useEffect(() => {
    hide(true);
    return () => hide(false);
  }, [hide]);
  // In the server's HTML too: the bar is hidden from the first paint, before this runs (AppTabBar).
  return <span hidden data-hides-tab-bar />;
}

/**
 * On phones, the project's main parts at the bottom of the screen (phoneTabs), and More: the sidebar as a menu. Not
 * where a page pins its actions to the bottom (PageActions).
 */
export function AppTabBar({ projects, fallbackSlug }: { projects: ProjectSummary[]; fallbackSlug: string | null }) {
  const pathname = usePathname();
  const current = useCurrentProject(projects, fallbackSlug);
  const params = useParams();
  const { setOpenMobile } = useSidebar();
  const { hidden } = useContext(TabBarHidden);
  const bar = params.project && current ? phoneTabs(current, pathname, params) : null;
  if (!bar || hidden) {
    return null;
  }
  const tab = "relative flex max-w-20 flex-1 flex-col items-center gap-0.5 rounded-xl pt-1.5 pb-1 text-xs font-medium text-muted-foreground [&>svg]:size-5";
  const on = "bg-card text-foreground shadow-xs ring-1 ring-sidebar-border";
  return (
    <nav
      aria-label="Main"
      data-tab-bar
      className="fixed inset-x-0 bottom-0 z-20 [display:var(--tab-bar,flex)] justify-around gap-1 bg-sidebar px-1.5 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:hidden"
    >
      {/* Over the bar: the page's end (AppShell's column), and Tuti's own chat launcher where it is (AppWidget), its popup
          and floating panel (wider than 640px) above that. */}
      <style>{`@media (width < 48rem) { [data-slot="page-column"] { padding-bottom: calc(var(--spacing) * 24); } [data-slot="page-column"]:has([data-app-widget]) { padding-bottom: calc(var(--spacing) * 44); } body > button[aria-controls="tuti-widget"] { bottom: calc(5rem + env(safe-area-inset-bottom)) !important; } #tuti-popup { bottom: calc(5rem + 68px + env(safe-area-inset-bottom)) !important; max-height: calc(100dvh - 5rem - 88px - env(safe-area-inset-bottom)) !important; } } @media (640px < width < 48rem) { #tuti-widget { bottom: calc(5rem + 68px + env(safe-area-inset-bottom)) !important; max-height: calc(100dvh - 5rem - 68px - 1.5rem - env(safe-area-inset-bottom)) !important; } }`}</style>
      {bar.tabs.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          aria-current={item === bar.open ? "page" : undefined}
          className={cn(tab, item === bar.open && on)}
        >
          <item.icon aria-hidden />
          {item.short ? (
            <>
              <span aria-hidden data-short>
                {item.short}
              </span>
              <span className="sr-only">{item.title}</span>
            </>
          ) : (
            item.title
          )}
          {!!item.badge && (
            // Part of the link's name ("Inbox 4 open").
            <span className={cn(COUNT, "absolute top-0.5 left-[calc(50%+0.25rem)] ring-2", item === bar.open ? "ring-card" : "ring-sidebar", countColour(item.badge))}>
              <NavCount badge={item.badge} />
            </span>
          )}
        </Link>
      ))}
      <button type="button" onClick={() => setOpenMobile(true)} className={cn(tab, !bar.open && on)}>
        <LayoutGridIcon aria-hidden />
        More
      </button>
    </nav>
  );
}

/** Opens ⌘K (components/command-menu.tsx), saying its shortcut as this platform writes it. */
function SearchButton() {
  const shortcut = useShortcutLabel("K");
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton tooltip={`Search (${shortcut})`} onClick={() => window.dispatchEvent(new Event(OPEN_COMMAND_MENU))}>
          <SearchIcon />
          <span className="flex-1">Search</span>
          <kbd aria-hidden className="rounded border bg-background px-1.5 font-sans text-xs text-muted-foreground group-data-[collapsible=icon]:hidden max-md:hidden">
            {shortcut}
          </kbd>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

export function initials(name: string) {
  return name
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

/** "(3) Inbox": the open conversations before every page's title, kept there as pages change it. */
function useOpenCountInTitle(count: number) {
  useEffect(() => {
    // The page's own title, and the one this put there: only that count comes off, never a "(2) …" a post's title starts with.
    let base = document.title;
    let shown: string | null = null;
    const apply = () => {
      if (document.title !== shown) {
        base = document.title;
      }
      shown = count > 0 ? `(${count}) ${base}` : base;
      if (document.title !== shown) {
        document.title = shown;
      }
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      if (document.title === shown) {
        document.title = base;
      }
    };
  }, [count]);
}

export function useCurrentProject(projects: ProjectSummary[], fallbackSlug: string | null) {
  const params = useParams<{ project?: string }>();
  const slug = params.project ?? fallbackSlug;
  return projects.find((p) => p.slug === slug) ?? null;
}

/** A portal's address without its scheme: its host, and its path where it's under a site's (acme.com/portal). */
const portalLabel = (url: string) => {
  const { host, pathname } = new URL(url);
  return `${host}${pathname.replace(/\/$/, "")}`;
};

type Count = { count: number; label: string; urgent?: boolean };

/** A count's pill, as the sidebar's and the tab bar's: 11.5px numerals on a 16px pill. */
const COUNT = "h-4 min-w-4 rounded-full px-1 text-center text-[11.5px] leading-4 font-semibold tabular-nums";

/** Filled: orange where people wait on the team (the Inbox), neutral otherwise. */
const countColour = (badge: Count) => (badge.urgent ? "bg-beak text-beak-foreground" : "bg-sidebar-foreground/70 text-sidebar dark:bg-sidebar-foreground/25 dark:text-sidebar-foreground");

/** A count's text: past 99, "99+" on screen, read out in full ("150 open"). */
export function NavCount({ badge }: { badge: Count }) {
  return badge.count <= 99 ? (
    <>
      {badge.count}
      <span className="sr-only"> {badge.label}</span>
    </>
  ) : (
    <>
      <span aria-hidden>99+</span>
      <span className="sr-only">
        {badge.count} {badge.label}
      </span>
    </>
  );
}

const countId = (title: string) => `nav-count-${title.toLowerCase().replace(/\W+/g, "-")}`;

/** `short`: its phone tab's label where the title doesn't fit on one line there (the title stays its name). */
type NavItem = { title: string; short?: string; href: string; icon: LucideIcon; section?: boolean; also?: string; badge?: Count | false; product?: Product };

/** The project's pages, in groups by how often each is used: the daily ones, then Users, then Settings; none of an off product's. */
function projectNav(project: ProjectSummary): NavItem[][] {
  const base = `/app/${project.slug}`;
  // Counts where work waits.
  // `urgent`: people are waiting on the team (the Inbox), its count filled in orange.
  const waits = (count: number, label: string, urgent = false) => count > 0 && { count, label, urgent };
  const nav: NavItem[][] = [
    [
      { title: "Home", href: base, icon: HouseIcon },
      { title: "Inbox", href: `${base}/inbox`, icon: InboxIcon, section: true, badge: waits(project.openConversations, "open", true), product: "INBOX" },
      // Its Boards (/feedback/boards) too, and a post's page (/p/<number>).
      { title: "Feedback", href: `${base}/feedback`, icon: LightbulbIcon, section: true, also: `${base}/p`, badge: waits(project.toTriage, "to triage"), product: "FEEDBACK" },
      { title: "Roadmap", href: `${base}/feedback/roadmap`, icon: MapIcon, product: "FEEDBACK" },
      { title: "Changelog", href: `${base}/changelog`, icon: MegaphoneIcon, section: true, product: "CHANGELOG" },
      { title: "Help center", href: `${base}/help-center`, icon: BookOpenIcon, section: true, product: "HELP_CENTER" },
      { title: "Code changes", short: "Changes", href: `${base}/code-changes`, icon: GitPullRequestIcon, section: true, badge: waits(project.changesWaiting, "to review") },
    ],
    [
      { title: "Users", href: `${base}/users`, icon: ContactRoundIcon },
      { title: "Reporting", href: `${base}/reporting`, icon: ChartColumnIcon, section: true },
    ],
    [
      // Every member's: Team is in it (and the rest of its pages, for owners and admins).
      { title: "Settings", href: `${base}/settings`, icon: SettingsIcon, section: true },
    ],
  ];
  return nav.map((group) => group.filter((item) => !item.product || !project.productsOff.includes(item.product)));
}

/** The project's logo in a square (each in its own mode, if it has a dark one), or its initial. */
function ProjectMark({ project, className }: { project: ProjectSummary; className: string }) {
  if (!project.logo) {
    return (
      <div className={cn("flex shrink-0 items-center justify-center bg-sidebar-primary font-semibold text-sidebar-primary-foreground", className)}>
        {project.name.slice(0, 1).toUpperCase()}
      </div>
    );
  }
  // eslint-disable-next-line @next/next/no-img-element -- from media storage, already resized
  const image = (src: string, mode?: string) => <img src={src} alt="" className={cn("shrink-0 object-contain", className, mode)} />;
  return (
    <>
      {image(project.logo, project.logoDark ? "dark:hidden" : undefined)}
      {project.logoDark && image(project.logoDark, "hidden dark:block")}
    </>
  );
}

function ProjectSwitcher({ projects, current }: { projects: ProjectSummary[]; current: ProjectSummary | null }) {
  const { isMobile } = useSidebar();

  if (!current) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton size="lg" render={<Link href="/app/new" />}>
            <div className="flex aspect-square size-8 items-center justify-center rounded-lg border">
              <PlusIcon className="size-4" />
            </div>
            <span className="font-medium">Create a project</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<SidebarMenuButton size="lg" className="data-popup-open:bg-sidebar-accent" />}
          >
            <ProjectMark project={current} className="size-8 rounded-lg text-sm" />
            <div className="grid flex-1 text-left text-sm leading-tight">
              <span className="truncate font-medium">{current.name}</span>
              <span className="truncate text-xs text-muted-foreground">{portalLabel(current.portalUrl)}</span>
            </div>
            <ChevronsUpDownIcon className="ml-auto" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="min-w-56"
            align="start"
            side={isMobile ? "bottom" : "right"}
            sideOffset={4}
          >
            <DropdownMenuItem render={<a href={current.portalUrl} target="_blank" rel="noreferrer" />}>
              <ExternalLinkIcon />
              <span className="flex min-w-0 flex-col">
                View portal
                <span className="truncate text-xs text-muted-foreground">{portalLabel(current.portalUrl)}</span>
              </span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel className="text-xs text-muted-foreground">Projects</DropdownMenuLabel>
              {projects.map((project) => (
                <DropdownMenuItem key={project.slug} render={<Link href={`/app/${project.slug}`} />}>
                  <ProjectMark project={project} className="size-6 rounded-md text-xs" />
                  <span className="truncate">{project.name}</span>
                  {project.slug === current.slug && <span className="ml-auto text-xs text-muted-foreground">Current</span>}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem render={<Link href="/app/new" />}>
              <div className="flex size-6 items-center justify-center rounded-md border">
                <PlusIcon className="size-4" />
              </div>
              Add project
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function NavUser({ user }: { user: { name: string; email: string; image: string | null; licenses?: boolean } }) {
  const { isMobile } = useSidebar();
  const router = useRouter();
  const { theme, setTheme } = useTheme();

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<SidebarMenuButton size="lg" className="data-popup-open:bg-sidebar-accent" />}
          >
            <Avatar className="size-8 rounded-lg">
              {user.image && <AvatarImage src={user.image} alt="" />}
              <AvatarFallback className="rounded-lg">{initials(user.name)}</AvatarFallback>
            </Avatar>
            <div className="grid flex-1 text-left text-sm leading-tight">
              <span className="truncate font-medium">{user.name}</span>
              <span className="truncate text-xs text-muted-foreground">{user.email}</span>
            </div>
            <ChevronsUpDownIcon className="ml-auto size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="min-w-56" side={isMobile ? "bottom" : "right"} align="end" sideOffset={4}>
            <DropdownMenuItem render={<Link href="/app/account" />}>
              <UserIcon />
              Account settings
            </DropdownMenuItem>
            {user.licenses && (
              <DropdownMenuItem render={<Link href="/app/licenses" />}>
                <TicketIcon />
                Licenses
              </DropdownMenuItem>
            )}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <SunIcon />
                Theme
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuRadioGroup
                  value={theme ?? "system"}
                  onValueChange={(value) => {
                    // Their own pick, not a portal's default (see ColorSchemeScript).
                    localStorage.removeItem(THEME_DEFAULT_KEY);
                    setTheme(String(value));
                  }}
                >
                  <DropdownMenuRadioItem value="light">
                    <SunIcon />
                    Light
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="dark">
                    <MoonIcon />
                    Dark
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="system">
                    <MonitorIcon />
                    System
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={async () => {
                await authClient.signOut();
                // To signing in again, not "/": that's the marketing site on Tuti's cloud (apps/marketing), another app.
                router.push("/app/auth/sign-in");
                router.refresh();
              }}
            >
              <LogOutIcon />
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
