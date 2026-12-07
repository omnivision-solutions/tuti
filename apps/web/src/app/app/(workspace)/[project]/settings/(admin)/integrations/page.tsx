import type { Metadata } from "next";
import { aiProvider, codeChangesEnabled } from "@tuti/shared";
import { cn } from "cn";
import { ChevronRightIcon, HashIcon } from "lucide-react";
import { cookies } from "next/headers";
import Link from "next/link";

import { GithubAccountChoice } from "@/components/github-connection";
import { GithubMark } from "@tuti/ui/github-mark";
import { SettingBlock, SettingsCard, SettingsPane } from "@/components/settings-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { SlackAction } from "@/components/slack-connection";
import { ACCOUNTS_COOKIE, githubConfig } from "@/lib/github";
import { slackConfig } from "@/lib/slack";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Integrations · Settings" };

/** An integration's row, padded as a `SettingRow`. */
const ROW = "flex items-center gap-3 px-4 py-3.75 @min-[34rem]/settings:px-5";

/** Where a self-hoster finds what to set up (its variables are in `.env.example`), so the page names none. */
const SELF_HOSTING_DOCS = "https://github.com/omnivision-solutions/tuti/blob/main/docs/self-hosting.md#github-and-slack";

/** Under an integration this server has no app for, in place of its Connect. */
const NOT_SET_UP = (
  <SettingBlock className="text-sm text-muted-foreground">
    <p>
      Not set up on this server.{" "}
      <a href={SELF_HOSTING_DOCS} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
        Self-hosting guide
      </a>
    </p>
  </SettingBlock>
);

const GITHUB_RESULTS: Record<string, string> = {
  disconnected: "GitHub disconnected.",
  expired: "That took too long. Try connecting again.",
  unconfirmed: "GitHub couldn't confirm that you can use that installation. Try connecting again.",
};

const SLACK_RESULTS: Record<string, string> = {
  taken: "That Slack workspace is connected to another project. A Slack admin can move it here.",
  expired: "That took too long. Try adding Slack again.",
  unconfirmed: "Slack didn't confirm the install. Try adding Slack again.",
  otherWorkspace: "Slack is already added from another workspace. Remove it first.",
};

/** Settings → Integrations: GitHub (a row to connect it, or to its settings once connected) and Slack, each saying so where the server has no app for it. */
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
  // Read only where the server has a Slack app, as GitHub's Connect.
  const slack = slackConfig() && (await trpc.slack.status({ project: slug }));
  const slackNotice = slack && typeof slackResult === "string" ? SLACK_RESULTS[slackResult] : undefined;

  // As GitHub's own page: Autopilot reads pull requests only while the project has it on.
  const githubFor = codeChangesEnabled() && analyseCodeChanges ? "Pull requests for the changelog and Autopilot" : "Pull requests for the changelog";

  return (
    <SettingsPane title="Integrations" description="What reaches this project from GitHub and Slack.">
      {typeof githubResult === "string" && GITHUB_RESULTS[githubResult] && (
        <Alert variant={githubResult === "disconnected" ? "default" : "destructive"}>
          <AlertDescription>{GITHUB_RESULTS[githubResult]}</AlertDescription>
        </Alert>
      )}
      {slackNotice && (
        <Alert variant="destructive">
          <AlertDescription>{slackNotice}</AlertDescription>
        </Alert>
      )}
      <SettingsCard>
        {installation ? (
          <Link href={`/app/${slug}/settings/integrations/github`} className={cn(ROW, "rounded-xl transition-colors hover:bg-muted/50")}>
            <GithubMark className="size-6 shrink-0" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-sm font-semibold wrap-anywhere">GitHub · {installation.accountLogin}</span>
              <span className="text-xs text-muted-foreground">{githubFor}</span>
            </span>
            <Badge>Connected</Badge>
            <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </Link>
        ) : (
          <>
            <div className={ROW}>
              <GithubMark className="size-6 shrink-0" />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <h2 className="text-sm font-semibold">GitHub</h2>
                <p className="text-xs text-muted-foreground">{githubFor}</p>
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
              NOT_SET_UP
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
      <SettingsCard>
        <div className={ROW}>
          <HashIcon aria-hidden className="size-6 shrink-0" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h2 className="text-sm font-semibold wrap-anywhere">{slack && slack.workspace ? `Slack · ${slack.workspace}` : "Slack"}</h2>
            {/* Moved by a Slack admin: said here until Slack is added again. */}
            <p className="text-xs text-muted-foreground">{slack && slack.disconnected ? "Slack was disconnected: a Slack admin added it to another project" : "Turn messages into posts"}</p>
          </div>
          {slack && <SlackAction projectSlug={slug} workspace={slack.workspace} />}
        </div>
        {!slack && NOT_SET_UP}
      </SettingsCard>
    </SettingsPane>
  );
}
