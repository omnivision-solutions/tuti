import { cn } from "cn";
import {
  AppWindowIcon,
  ArrowRightIcon,
  BookOpenIcon,
  CheckIcon,
  GitMergeIcon,
  KeyRoundIcon,
  LightbulbIcon,
  LinkIcon,
  MailIcon,
  MegaphoneIcon,
  MessageCircleIcon,
  PlusIcon,
  SearchIcon,
  SparklesIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

/**
 * Home's "Get set up": a small picture of what each step gives the team, beside it (on a phone over it). Drawn with
 * the app's tokens, decorative (the step's title and line say it), with made-up sample names.
 */
export function SetupPicture({ step, projectName, can }: { step: string; projectName: string; can: Can }) {
  const Picture = PICTURES[step];
  return Picture ? <Picture projectName={projectName} can={can} /> : null;
}

/** What the server and the plan can do: a picture shows the AI's part only where it can. */
export type Can = { /** The server's AI answers questions. */ answers: boolean; /** The project has Autopilot: its plan includes it and the server can run it. */ autopilot: boolean };

const PICTURES: Record<string, (props: { projectName: string; can: Can }) => ReactNode> = {
  // What comes across from the old tool, ticking off.
  import: () => (
    <Frame>
      <div className="flex items-center gap-2 border-b px-3.5 py-3 font-semibold">
        <span className="flex items-center gap-1.5 font-medium text-muted-foreground">
          <span className="size-5 rounded-md border border-dashed bg-muted" />
          Old tool
        </span>
        <ArrowRightIcon className="size-3.5 text-muted-foreground" />
        <span className="flex items-center gap-1.5">
          <span className="size-5 rounded-md bg-primary" />
          Tuti
        </span>
      </div>
      <div className="py-1.5">
        <Got icon={LightbulbIcon} label="Posts and votes" done />
        <Got icon={BookOpenIcon} label="Articles" done />
        <Got icon={MegaphoneIcon} label="Changelog" done />
        <Got icon={UsersIcon} label="Users" />
      </div>
    </Frame>
  ),
  // The portal in the team's own colour, and colours to pick from.
  brand: ({ projectName }) => (
    <Frame>
      <div className="flex items-center gap-2 border-b px-3.5 py-2.5">
        <span className="size-5 shrink-0 rounded-md bg-avatar-6" />
        <span className="min-w-0 flex-1 truncate font-semibold">{projectName}</span>
        <Bar className="w-5" />
        <Bar className="w-5" />
      </div>
      <div className="bg-linear-to-b from-avatar-6/10 to-transparent px-3.5 pt-4 pb-3.5 text-center">
        <div className="font-heading text-[0.9375rem] font-semibold">How can we help?</div>
        <div className="mx-auto mt-2 flex max-w-48 items-center gap-1.5 rounded-full border border-avatar-6/40 bg-card py-1 pr-1 pl-2.5 text-muted-foreground">
          <SearchIcon className="size-3" />
          <span className="flex-1" />
          <span className="h-4 w-8 rounded-full bg-avatar-6" />
        </div>
      </div>
      <div className="flex items-center gap-2 border-t px-3.5 py-2.5">
        {["bg-primary", "bg-avatar-5", "bg-avatar-6 ring-2 ring-avatar-6 ring-offset-2 ring-offset-card", "bg-avatar-4", "bg-avatar-2"].map((colour) => (
          <span key={colour} className={cn("size-5 rounded-full", colour)} />
        ))}
      </div>
    </Frame>
  ),
  // An article, published.
  article: () => (
    <Frame className="flex flex-col gap-2 p-3.5">
      <div className="flex items-center gap-2">
        <Tag>
          <CheckIcon className="size-3" strokeWidth={3} />
          Published
        </Tag>
        <span className="text-xs text-muted-foreground">Getting started</span>
      </div>
      <div className="font-heading text-base leading-tight font-semibold">Connect your calendar</div>
      <Bar className="w-full" />
      <Bar className="w-11/12" />
      <Bar className="w-2/3" />
      <div className="flex h-12 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        <AppWindowIcon className="size-4" />
      </div>
      <Bar className="w-4/5" />
    </Frame>
  ),
  // A question, and the AI's answer from an article.
  ask: () => (
    <Frame className="flex flex-col gap-2 p-3">
      <div className="self-end rounded-2xl rounded-br-sm bg-primary px-3 py-1.5 text-primary-foreground">How do I sync my calendar?</div>
      <div className="self-start rounded-2xl rounded-bl-sm bg-muted px-3 py-2">
        <div className="mb-1 flex items-center gap-1 text-xs font-semibold text-soft-foreground">
          <SparklesIcon className="size-3.5" />
          AI
        </div>
        Open Settings, then Calendars, and choose yours.
        <div className="mt-2 inline-flex items-center gap-1 rounded-full border bg-card px-2 py-0.5 text-xs">
          <BookOpenIcon className="size-3" />
          Connect your calendar
        </div>
      </div>
    </Frame>
  ),
  // A merged pull request, and what Autopilot does with it; without Autopilot, the post it's linked to.
  github: ({ can }) => (
    <Frame>
      <div className="flex items-center gap-2 px-3.5 py-3">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-foreground text-background">
          <GitMergeIcon className="size-3.5" />
        </span>
        <span className="min-w-0 flex-1 truncate font-semibold">Calendar sync</span>
        <Tag className="bg-secondary text-secondary-foreground">Merged</Tag>
      </div>
      {can.autopilot ? (
        <>
          <div className="flex items-center gap-1.5 bg-soft px-3.5 py-1 text-xs font-semibold text-soft-foreground">
            <SparklesIcon className="size-3.5" />
            Autopilot
          </div>
          <div className="py-1.5">
            <Got icon={MegaphoneIcon} label="Changelog entry drafted" done />
            <Got icon={LightbulbIcon} label="Post moved to In progress" done />
            <Got icon={BookOpenIcon} label="Article updated" done />
          </div>
        </>
      ) : (
        <div className="flex items-center gap-2.5 border-t px-3.5 py-2.5">
          <span className="flex size-6.5 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <LightbulbIcon className="size-3.5" />
          </span>
          <span className="min-w-0 flex-1 truncate">Sync with my calendar</span>
          <LinkIcon className="size-3.5 text-muted-foreground" />
        </div>
      )}
    </Frame>
  ),
  // A new changelog entry.
  changelog: () => (
    <Frame>
      <div className="flex h-14 items-center justify-center bg-linear-120 from-soft to-muted text-soft-foreground">
        <MegaphoneIcon className="size-6" />
      </div>
      <div className="flex flex-col gap-2 px-3.5 pt-3 pb-3.5">
        <div className="flex items-center gap-2">
          <Tag>New</Tag>
          <span className="text-xs text-muted-foreground">Today</span>
        </div>
        <div className="font-heading text-base leading-tight font-semibold">Calendar sync</div>
        <Bar className="w-full" />
        <Bar className="w-2/3" />
      </div>
    </Frame>
  ),
  // A site with the widget's panel open.
  widget: () => (
    <Frame className="relative">
      <div className="flex h-5.5 items-center gap-1 border-b px-2.5">
        {[0, 1, 2].map((dot) => (
          <span key={dot} className="size-1.5 rounded-full bg-border" />
        ))}
      </div>
      <div className="flex h-36 flex-col gap-2 p-3.5">
        <Bar className="h-2.5 w-1/3" />
        <Bar className="w-1/2" />
        <Bar className="w-5/12" />
        <Bar className="w-1/4" />
      </div>
      <div className="absolute right-2.5 bottom-11 flex w-28 flex-col gap-1.5 rounded-lg border bg-card p-2 text-xs shadow-md">
        {(
          [
            [BookOpenIcon, "Help"],
            [LightbulbIcon, "Feedback"],
            [MegaphoneIcon, "What's new"],
          ] as const
        ).map(([Icon, label]) => (
          <span key={label} className="flex items-center gap-1.5">
            <Icon className="size-3 text-soft-foreground" />
            {label}
          </span>
        ))}
      </div>
      <span className="absolute right-2.5 bottom-2.5 flex size-7.5 items-center justify-center rounded-full bg-primary text-primary-foreground">
        <MessageCircleIcon className="size-4" />
      </span>
    </Frame>
  ),
  // Conversations from the widget and from email in one list; one the AI already answered, where it can.
  support: ({ can }) => (
    <Frame className="py-1">
      {(
        [
          ["MO", "bg-avatar-1", "Maya Okafor", "Reminder sent twice again", MessageCircleIcon, false],
          ["LP", "bg-avatar-3", "Leo Park", "Seats on the annual plan", MailIcon, false],
          ["IS", "bg-avatar-5", "Ivo Sato", "Can I export my events?", MessageCircleIcon, true],
        ] as const
      ).map(([initials, colour, name, subject, Via, ai]) => (
        <div key={name} className="flex items-center gap-2.5 px-3.5 py-2 not-first:border-t">
          <Face initials={initials} colour={colour} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 font-semibold">
              {name}
              {ai && can.answers && (
                <Tag>
                  <SparklesIcon className="size-2.5" />
                  AI answered
                </Tag>
              )}
            </div>
            <div className="truncate text-muted-foreground">{subject}</div>
          </div>
          <Via className="size-3.5 text-muted-foreground" />
        </div>
      ))}
    </Frame>
  ),
  // A post that says who it's from.
  sso: ({ projectName }) => (
    <Frame className="flex flex-col gap-2.5 p-3.5">
      <div className="flex items-center gap-2.5">
        <Face initials="MO" colour="bg-avatar-1" className="size-8.5" />
        <div className="min-w-0 flex-1">
          <div className="font-semibold">Maya Okafor</div>
          <div className="text-xs text-muted-foreground">Northwind</div>
        </div>
        <Tag className="bg-secondary text-secondary-foreground">Pro plan</Tag>
      </div>
      <div className="rounded-2xl rounded-tl-sm bg-muted px-3 py-2">We&apos;d use this across our whole team.</div>
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <KeyRoundIcon className="size-3.5 shrink-0" />
        <span className="truncate">Signed in with {projectName}</span>
      </div>
    </Frame>
  ),
  // Teammates, and one more on the way.
  team: () => (
    <Frame>
      <div className="flex justify-center px-3.5 pt-4 pb-3">
        {(
          [
            ["OO", "bg-avatar-2"],
            ["LP", "bg-avatar-3"],
            ["MK", "bg-avatar-6"],
          ] as const
        ).map(([initials, colour]) => (
          <Face key={initials} initials={initials} colour={colour} className="-ml-2 size-9.5 first:ml-0" />
        ))}
        <span className="-ml-2 flex size-9.5 items-center justify-center rounded-full border-[1.5px] border-dashed bg-card text-muted-foreground">
          <PlusIcon className="size-4" />
        </span>
      </div>
      <div className="mx-2.5 mb-3 flex items-center gap-1.5 rounded-full border py-1 pr-1 pl-2.5">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">sam@example.com</span>
        <Tag className="bg-muted text-muted-foreground">Admin</Tag>
        <span className="flex h-6 items-center rounded-full bg-primary px-3 text-xs font-medium text-primary-foreground">Invite</span>
      </div>
    </Frame>
  ),
};

function Frame({ className, children }: { className?: string; children: ReactNode }) {
  return <div aria-hidden className={cn("w-68 overflow-hidden rounded-xl border bg-card text-[0.8125rem] leading-snug shadow-lg", className)}>{children}</div>;
}

/** A line of text, drawn. */
function Bar({ className }: { className?: string }) {
  return <span className={cn("block h-1.5 shrink-0 rounded-full bg-muted", className)} />;
}

function Tag({ className, children }: { className?: string; children: ReactNode }) {
  return <span className={cn("inline-flex items-center gap-1 rounded-full bg-soft px-2 text-xs font-semibold whitespace-nowrap text-soft-foreground", className)}>{children}</span>;
}

function Face({ initials, colour, className }: { initials: string; colour: string; className?: string }) {
  return <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-avatar-foreground ring-2 ring-card", colour, className)}>{initials}</span>;
}

/** Something that comes across: ticked once it has, a bar while it's on its way. */
function Got({ icon: Icon, label, done = false }: { icon: LucideIcon; label: string; done?: boolean }) {
  return (
    <div className="flex items-center gap-2.5 px-3.5 py-1.5">
      <span className="flex size-6.5 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        <Icon className="size-3.5" />
      </span>
      <span className="flex-1">{label}</span>
      {done ? (
        <CheckIcon className="size-4 text-primary" strokeWidth={2.5} />
      ) : (
        <span className="h-1.5 w-13 overflow-hidden rounded-full bg-muted">
          <span className="block h-full w-3/5 rounded-full bg-primary" />
        </span>
      )}
    </div>
  );
}
