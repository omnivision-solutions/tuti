import type { Metadata } from "next";
import { aiProvider, codeChangesEnabled } from "@tuti/shared";
import { cn } from "cn";
import { ChevronRightIcon, GitMergeIcon, HashIcon, SquareKanbanIcon, TicketIcon } from "lucide-react";
import { cookies } from "next/headers";
import Link from "next/link";

import { GithubAccountChoice } from "@/components/github-connection";
import { GithubMark } from "@tuti/ui/github-mark";
import { SettingBlock, SettingsCard, SettingsPane } from "@/components/settings-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { SlackRemoveButton } from "@/components/slack-remove";
import { ACCOUNTS_COOKIE, githubConfig } from "@/lib/github";
import { slackConfig } from "@/lib/slack";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Integrations · Settings" };

/** What's on the way (docs/plan.md, Later), so a team sees it's coming. */
const comingSoon = () => [
  { name: "GitLab", icon: GitMergeIcon },
  { name: "Linear", icon: SquareKanbanIcon },
  { name: "Jira", icon: TicketIcon },
  // Slack's own card replaces its tile where the server has a Slack app.
  ...(slackConfig() ? [] : [{ name: "Slack", icon: HashIcon }]),
];

/** GitHub's row, padded as a `SettingRow`. */
const ROW = "flex items-center gap-3 px-4 py-3.5 @min-[34rem]/settings:px-5";

const GITHUB_RESULTS: Record<string, string> = {
  disconnected: "GitHub disconnected.",
  expired: "That took too long. Try connecting again.",
  unconfirmed: "GitHub couldn't confirm that you can use that installation. Try connecting again.",
};

const SLACK_RESULTS: Record<string, string> = {
  taken: "That Slack workspace is connected to another project. A Slack admin can move it here.",
  expired: "That took too long. Try adding Slack again.",
  unconfirmed: "Slack didn't confirm the install. Try adding Slack again.",
};

/** Settings → Integrations: GitHub (a row to connect it, or to its settings once connected), Slack (where the server has its app), and the tools on the way as a line of tiles. */
export default async function IntegrationsSettingsPage(props: PageProps<"/app/[project]/settings/integrations">) {
  const { project: slug } = await props.params;
  const { github: githubResult, slack: slackResult } = await props.searchParams;
  const github = githubConfig();
  const trpc = await serverCaller();
  // Owners and admins only (settings.integrations): anyone else gets a 404. Back from "Connect GitHub", with the accounts
  // the person has the app on (a signed cookie, checked for this project there).
  const { github: installation, analyseCodeChanges, accounts } = await trpc.settings.integrations({
    project: slug,
    ...(githubResult === "choose" && { accounts: (await cookies()).get(ACCOUNTS_COOKIE)?.value ?? "" }),
  });
  // Shown only where the server has a Slack app, as GitHub's Connect.
  const slack = slackConfig() && (await trpc.slack.status({ project: slug }));
  const slackNotice = slack && ((typeof slackResult === "string" ? SLACK_RESULTS[slackResult] : undefined) || (slack.disconnected && "Slack was disconnected: a Slack admin added it to another project."));

  // As GitHub's own page: Autopilot reads pull requests only while the project has it on.
  const githubFor = codeChangesEnabled() && analyseCodeChanges ? "Pull requests for the changelog and Autopilot" : "Pull requests for the changelog";

  return (
    <SettingsPane title="Integrations">
      {typeof githubResult === "string" && GITHUB_RESULTS[githubResult] && (
        <Alert variant={githubResult === "disconnected" ? "default" : "destructive"}>
          <AlertDescription>{GITHUB_RESULTS[githubResult]}</AlertDescription>
        </Alert>
      )}
      {slackNotice && (
        <Alert variant={slackResult ? "destructive" : "default"}>
          <AlertDescription>{slackNotice}</AlertDescription>
        </Alert>
      )}
      <SettingsCard>
        {installation ? (
          <Link href={`/app/${slug}/settings/integrations/github`} className={cn(ROW, "rounded-xl transition-colors hover:bg-muted/50")}>
            <GithubMark className="size-6 shrink-0" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium wrap-anywhere">GitHub · {installation.accountLogin}</span>
              <span className="text-sm text-muted-foreground">{githubFor}</span>
            </span>
            <Badge>Connected</Badge>
            <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </Link>
        ) : (
          <>
            <div className={ROW}>
              <GithubMark className="size-6 shrink-0" />
              <div className="flex min-w-0 flex-1 flex-col">
                <h2 className="font-medium">GitHub</h2>
                <p className="text-sm text-muted-foreground">{githubFor}</p>
              </div>
              {github && accounts.length === 0 && (
                <a
                  href={`/api/github/install?${new URLSearchParams({ project: slug })}`}
                  className={buttonVariants({ variant: "outline", size: "sm", className: "shrink-0" })}
                  aria-label="Connect GitHub"
                >
                  Connect
                  <ChevronRightIcon />
                </a>
              )}
            </div>
            {!github ? (
              <SettingBlock className="text-sm text-muted-foreground">
                <p>GitHub isn&apos;t set up on this server (see GITHUB_APP_* in .env.example).</p>
              </SettingBlock>
            ) : (
              (accounts.length > 0 || codeChangesEnabled()) && (
                <SettingBlock className="text-sm">
                  {accounts.length > 0 && <GithubAccountChoice projectSlug={slug} accounts={accounts} />}
                  {/* What leaves the server once it's connected, said before connecting. */}
                  {codeChangesEnabled() && (
                    <p className="text-muted-foreground">
                      Tuti sends each merged pull request&apos;s diff, without secrets, to {aiProvider()} to propose the feedback it resolves and the docs it
                      changes, and the repository&apos;s files when Verify checks an article against them. You can turn that off once it&apos;s connected.
                    </p>
                  )}
                </SettingBlock>
              )
            )}
          </>
        )}
      </SettingsCard>
      {slack && (
        <SettingsCard>
          <div className={ROW}>
            <HashIcon aria-hidden className="size-6 shrink-0" />
            <div className="flex min-w-0 flex-1 flex-col">
              <h2 className="font-medium wrap-anywhere">{slack.workspace ? `Slack · ${slack.workspace}` : "Slack"}</h2>
              <p className="text-sm text-muted-foreground">Turn messages into posts</p>
            </div>
            {slack.workspace ? (
              <SlackRemoveButton projectSlug={slug} workspace={slack.workspace} />
            ) : (
              <a href={`/api/slack/install?${new URLSearchParams({ project: slug })}`} className={buttonVariants({ variant: "outline", size: "sm", className: "shrink-0" })}>
                Add to Slack
              </a>
            )}
          </div>
        </SettingsCard>
      )}
      <section aria-labelledby="soon-heading" className="@container flex flex-col gap-2">
        <h2 id="soon-heading" className="text-base font-semibold">
          Coming soon
        </h2>
        <ul className="grid grid-cols-2 gap-2 @min-[34rem]:grid-cols-4">
          {comingSoon().map(({ name, icon: Icon }) => (
            <li key={name} className="flex min-w-0 items-center gap-2.5 rounded-xl border bg-card px-3 py-2.5 font-medium">
              <Icon aria-hidden className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{name}</span>
              <Badge variant="secondary">Soon</Badge>
            </li>
          ))}
        </ul>
      </section>
    </SettingsPane>
  );
}
