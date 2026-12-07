import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { GithubAccountChoice, GithubConnectionMenu, GithubRepositories } from "@/components/github-connection";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { SettingBlock, SettingsCard, SettingsPane } from "@/components/settings-card";
import { formatDate } from "@/lib/format";
import { ACCOUNTS_COOKIE, githubConfig, installationSettingsUrl } from "@/lib/github";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "GitHub · Settings" };

/** Where a self-hoster finds what to set up, so the page names no variable. */
const SELF_HOSTING_DOCS = "https://github.com/omnivision-solutions/tuti/blob/main/docs/self-hosting.md#github-and-slack";

const GITHUB_RESULTS: Record<string, string> = {
  connected: "GitHub is connected. Add the repositories that belong to this project.",
};

/**
 * Settings → Integrations → GitHub (Manage): the connection (its account in the header, with what's rarely done to it
 * under ⋯) and the project's repositories.
 */
export default async function GithubIntegrationPage(props: PageProps<"/app/[project]/settings/integrations/github">) {
  const { project: slug } = await props.params;
  const { github: githubResult } = await props.searchParams;
  const github = githubConfig();
  const trpc = await serverCaller();
  // Owners and admins only (settings.github): anyone else gets a 404. Back from "Switch account", with the other
  // accounts the person has the app on (a signed cookie, checked for this project there).
  const { connection: installation, repositories, accounts } = await trpc.settings.github({
    project: slug,
    ...(githubResult === "choose" && { accounts: (await cookies()).get(ACCOUNTS_COOKIE)?.value ?? "" }),
  });
  const integrations = `/app/${slug}/settings/integrations`;
  if (!installation) {
    redirect(integrations);
  }

  const connected = `Connected · ${installation.accountLogin}`;

  return (
    <SettingsPane
      title="GitHub"
      back={{ href: integrations, label: "Integrations" }}
      actions={
        <>
          {/* From 56rem, where the header has room for it beside the title; the longest logins are cut before the title is. */}
          <Badge title={connected} className="hidden max-w-[30vw] @min-[56rem]/app:inline-flex">
            <span className="truncate">{connected}</span>
          </Badge>
          <GithubConnectionMenu
            projectSlug={slug}
            account={installation.accountLogin}
            connected={formatDate(installation.createdAt)}
            switchUrl={github ? `/api/github/install?${new URLSearchParams({ project: slug })}` : null}
          />
        </>
      }
    >
      {/* Narrower, the header has no room for it: here, where a long account name wraps. */}
      <Badge className="-mb-3 h-auto max-w-full justify-start text-left break-all whitespace-normal @min-[56rem]/app:hidden">{connected}</Badge>
      {!github && (
        <Alert variant="destructive">
          <AlertDescription>
            GitHub isn&apos;t set up on this server any more, so nothing reaches this project from it. Set it up again (
            <a href={SELF_HOSTING_DOCS} target="_blank" rel="noreferrer" className="underline underline-offset-2">
              self-hosting guide
            </a>
            ), or disconnect.
          </AlertDescription>
        </Alert>
      )}
      {typeof githubResult === "string" && GITHUB_RESULTS[githubResult] && (
        <Alert>
          <AlertDescription>{GITHUB_RESULTS[githubResult]}</AlertDescription>
        </Alert>
      )}
      {accounts && (
        <SettingsCard
          title="Switch account"
          description={
            <>
              This project&apos;s repositories from @{installation.accountLogin} are removed, and you add the new account&apos;s.
            </>
          }
        >
          <SettingBlock className="text-sm">
            <GithubAccountChoice projectSlug={slug} accounts={accounts} />
          </SettingBlock>
        </SettingsCard>
      )}

      <GithubRepositories
        projectSlug={slug}
        account={installation.accountLogin}
        repositories={repositories}
        manageUrl={
          github
            ? installationSettingsUrl(github, installation.installationId, { login: installation.accountLogin, type: installation.accountType })
            : null
        }
        reconnectUrl={`/api/github/use?${new URLSearchParams({ project: slug, installation: String(installation.installationId) })}`}
      />
    </SettingsPane>
  );
}
