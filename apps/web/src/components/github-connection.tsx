"use client";

import { MoreHorizontalIcon, PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { autopilotError } from "@/components/autopilot-settings";
import { SettingRow, SettingsCard } from "@/components/settings-card";
import { errorMessage, useInOrder, useTRPCClient } from "@/components/trpc";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

/**
 * Settings → Integrations → GitHub's ⋯ menu, in the pane's header: the account and when it was connected (`connected`, a date), Refresh
 * list and Switch account (`switchUrl`, both only where the server has a GitHub App), and Disconnect, which asks first.
 */
export function GithubConnectionMenu({ projectSlug, account, connected, switchUrl }: { projectSlug: string; account: string; connected: string; switchUrl: string | null }) {
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const trpc = useTRPCClient();
  const id = useId();
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline" size="icon-sm" disabled={pending} focusableWhenDisabled aria-label="GitHub connection actions" />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        {/* Described by its first line, so a screen reader reads when it was connected as the menu opens. */}
        <DropdownMenuContent align="end" className="w-auto min-w-40" aria-describedby={`${id}-connected`}>
          <DropdownMenuGroup>
            {/* The account in full: the header's pill cuts the longest logins. */}
            <DropdownMenuLabel id={`${id}-connected`} className="max-w-72 wrap-anywhere">
              Connected to @{account} on {connected}
            </DropdownMenuLabel>
          </DropdownMenuGroup>
          {switchUrl && (
            <>
              <DropdownMenuItem
                onClick={() =>
                  startTransition(async () => {
                    let count: number;
                    try {
                      ({ count } = await trpc.github.refreshRepositories.mutate({ project: projectSlug }));
                    } catch (error) {
                      toast.error(errorMessage(error));
                      return;
                    }
                    toast.success(`List refreshed: ${count} ${count === 1 ? "repository" : "repositories"}`);
                    router.refresh();
                  })
                }
              >
                Refresh list
              </DropdownMenuItem>
              <DropdownMenuItem render={<a href={switchUrl} />}>Switch account</DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem variant="destructive" onClick={() => setOpen(true)}>
            Disconnect
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect GitHub?</AlertDialogTitle>
            <AlertDialogDescription>
              Pull requests and releases from @{account} stop reaching this project, and its repositories are free for other projects.
              Posts keep the links they have. The Tuti app stays installed on GitHub until you uninstall it there.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={pending}
              onClick={() =>
                startTransition(async () => {
                  try {
                    await trpc.github.disconnect.mutate({ project: projectSlug });
                  } catch (error) {
                    toast.error(errorMessage(error));
                    return;
                  }
                  // No refresh: this page would redirect, adding to the history; Integrations says it's disconnected.
                  router.replace(`/app/${projectSlug}/settings/integrations?github=disconnected`);
                })
              }
            >
              Disconnect
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export type GithubRepositoryRow = {
  id: number;
  fullName: string;
  included: boolean;
  /** The project that includes it instead (its name if you're on its team), or null. */
  elsewhere: string | null;
};

/**
 * Settings → Integrations → GitHub's Repositories card: the repositories that feed this project, each with Remove
 * under its ⋯, and "Add repository" at the title's right, a dialog to search the account's others. Each change saves at once.
 */
export function GithubRepositories({
  projectSlug,
  account,
  repositories,
  manageUrl,
  reconnectUrl,
}: {
  projectSlug: string;
  account: string;
  repositories: GithubRepositoryRow[];
  /** The installation's settings on GitHub, where its repositories are chosen (null when the server has no GitHub App). */
  manageUrl: string | null;
  /** GitHub's authorization again, to list the repositories the person reconnecting can access. */
  reconnectUrl: string;
}) {
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const trpc = useTRPCClient();
  // The page's queue: an add and a removal made quickly land in the order made, as they did before tRPC.
  const inOrder = useInOrder();
  const saved = () => new Set(repositories.filter((repo) => repo.included).map((repo) => repo.id));
  const [included, setIncluded] = useState(saved);
  // What's saved, when the page brings it again (a refresh, another tab's change): the card isn't remounted for it, so
  // focus stays where it is (on "Add repository" after a removal).
  const savedNow = JSON.stringify(repositories.map((repo) => [repo.id, repo.included]));
  const [seen, setSeen] = useState(savedNow);
  if (seen !== savedNow) {
    setSeen(savedNow);
    setIncluded(saved());
  }
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState("");
  // In full ("acme/app"), as GitHub and Autopilot's pages name it.
  const name = (repo: GithubRepositoryRow) => repo.fullName;
  const change = (repo: GithubRepositoryRow, on: boolean) => {
    const set = (value: boolean) =>
      setIncluded((current) => {
        const next = new Set(current);
        if (value) {
          next.add(repo.id);
        } else {
          next.delete(repo.id);
        }
        return next;
      });
    set(on);
    startTransition(async () => {
      try {
        await inOrder(() => trpc.github.setRepository.mutate({ project: projectSlug, repoId: repo.id, included: on }));
      } catch (error) {
        set(!on);
        toast.error(errorMessage(error));
        return;
      }
      toast.success(on ? `${name(repo)} added` : `${name(repo)} removed`);
      router.refresh();
    });
  };
  // The repository whose Remove was just pressed: its menu then hands focus to "Add repository".
  const removed = useRef<GithubRepositoryRow["id"] | null>(null);
  const ours = repositories.filter((repo) => included.has(repo.id));
  const query = search.trim().toLowerCase();
  const others = repositories.filter((repo) => !included.has(repo.id) && name(repo).toLowerCase().includes(query));

  return (
    <SettingsCard
      title="Repositories"
      count={ours.length}
      action={
        <Dialog open={adding} onOpenChange={setAdding}>
          <DialogTrigger render={<Button id="add-repository" variant="outline" size="sm" className="shrink-0" disabled={pending} focusableWhenDisabled />}>
            <PlusIcon />
            Add repository
          </DialogTrigger>
          <DialogContent className="text-sm">
            <DialogHeader>
              <DialogTitle>Add repository</DialogTitle>
            </DialogHeader>
            <Input
              autoFocus
              value={search}
              onChange={(event) => setSearch(event.currentTarget.value)}
              placeholder={`Search @${account}'s repositories`}
              aria-label="Search repositories"
            />
            <ul className="flex max-h-64 flex-col overflow-y-auto" aria-label="Repositories to add">
              {others.length === 0 ? (
                <li className="px-2 py-1.5 text-muted-foreground">
                  {repositories.length === included.size ? "Every listed repository is in this project." : "No repository matches."}
                </li>
              ) : (
                others.map((repo) => (
                  <li key={repo.id}>
                    <button
                      type="button"
                      className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent"
                      disabled={repo.elsewhere !== null}
                      onClick={() => {
                        setAdding(false);
                        setSearch("");
                        change(repo, true);
                      }}
                    >
                      <span className="min-w-0 break-all">{name(repo)}</span>
                      {repo.elsewhere && <span className="shrink-0 text-xs text-muted-foreground">In {repo.elsewhere}</span>}
                    </button>
                  </li>
                ))
              )}
            </ul>
          </DialogContent>
        </Dialog>
      }
    >
      {ours.length === 0 ? (
        <p className="px-4 py-3.5 text-sm text-muted-foreground @min-[34rem]/settings:px-5">No repository yet, so pull requests and releases are ignored.</p>
      ) : (
        <ul className="flex flex-col divide-y" aria-label="This project's repositories">
          {ours.map((repo) => (
            <li key={repo.id}>
              <SettingRow label={<span className="font-mono text-sm font-normal break-all">{name(repo)}</span>} inline>
                <DropdownMenu>
                  <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" disabled={pending} focusableWhenDisabled aria-label={`Actions for ${name(repo)}`} />}>
                    <MoreHorizontalIcon />
                  </DropdownMenuTrigger>
                  {/* Removed, its row and this menu's button go: focus moves to "Add repository" instead of being lost. */}
                  <DropdownMenuContent align="end" className="w-auto min-w-32" finalFocus={() => {
                      // Once: put back (a removal that failed, or added again), its menu hands focus to its own button.
                      if (removed.current !== repo.id) {
                        return true;
                      }
                      removed.current = null;
                      return document.getElementById("add-repository");
                    }}
                  >
                    <DropdownMenuItem
                      variant="destructive"
                      onClick={() => {
                        removed.current = repo.id;
                        change(repo, false);
                      }}
                    >
                      Remove
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </SettingRow>
            </li>
          ))}
        </ul>
      )}
      {manageUrl && (
        <p className="px-4 py-3 text-sm text-muted-foreground @min-[34rem]/settings:px-5">
          Missing one?{" "}
          <a href={manageUrl} target="_blank" rel="noreferrer" className="font-medium text-foreground underline underline-offset-4">
            Manage access on GitHub
          </a>
          , then{" "}
          <a href={reconnectUrl} className="font-medium text-foreground underline underline-offset-4">
            reconnect
          </a>
          .
        </p>
      )}
    </SettingsCard>
  );
}

/** After "Connect GitHub": the accounts the person has the Tuti app on, or install it on another. */
export function GithubAccountChoice({
  projectSlug,
  accounts,
}: {
  projectSlug: string;
  accounts: { id: number; account: { login: string; type: string } }[];
}) {
  return (
    <div className="flex flex-col gap-3">
      <p>Pick the GitHub account with this project&apos;s repositories.</p>
      {accounts.length > 0 && (
        <ul className="flex flex-col divide-y rounded-lg border" aria-label="GitHub accounts">
          {accounts.map(({ id, account }) => (
            <li key={id} className="flex items-center justify-between gap-3 px-3 py-2">
              <span>
                <strong>@{account.login}</strong>{" "}
                <span className="text-muted-foreground">{account.type === "User" ? "Personal account" : "Organization"}</span>
              </span>
              <a href={`/api/github/use?${new URLSearchParams({ project: projectSlug, installation: String(id) })}`} className={buttonVariants({ size: "sm" })}>
                Connect @{account.login}
              </a>
            </li>
          ))}
        </ul>
      )}
      <a href={`/api/github/install?${new URLSearchParams({ project: projectSlug, new: "1" })}`} className={buttonVariants({ variant: "outline", size: "sm", className: "self-start" })}>
        Install on another account
      </a>
    </div>
  );
}

/** Settings → Tuti AI → Code changes: a switch, a row of its card, saved at once; only owners change it (`owner`). */
export function CodeChangeSwitch({
  projectSlug,
  setting,
  on,
  owner,
}: {
  projectSlug: string;
  /** Analysing merged pull requests at all, or applying sure links by itself. */
  setting: "analysis" | "autoLinks";
  on: boolean;
  owner: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [checked, setChecked] = useState(on);
  const trpc = useTRPCClient();
  const inOrder = useInOrder();
  const router = useRouter();
  const id = setting === "analysis" ? "analyse-code-changes" : "auto-apply-links";
  return (
    <SettingRow label={setting === "analysis" ? "Analyse merged pull requests" : "Link posts"} htmlFor={id} inline>
      <Switch
        id={id}
        checked={checked}
        disabled={!owner}
        // Not disabled while it saves, which would drop keyboard focus: a second flip waits for the first.
        aria-disabled={pending || undefined}
        onChange={(event) => {
          if (pending) {
            return;
          }
          const next = event.currentTarget.checked;
          setChecked(next);
          startTransition(async () => {
            try {
              await inOrder(() => trpc.autopilot.update.mutate({ project: projectSlug, ...(setting === "analysis" ? { analyse: next } : { autoLinks: next }) }));
            } catch (error) {
              setChecked(!next);
              toast.error(autopilotError(error));
              return;
            }
            if (setting === "analysis") {
              toast.success(next ? "Code changes on" : "Code changes off");
            } else {
              toast.success(next ? "Tuti AI links posts by itself" : "Tuti AI doesn't link posts");
            }
            router.refresh();
          });
        }}
      />
    </SettingRow>
  );
}
