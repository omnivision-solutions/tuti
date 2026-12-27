import { prisma } from "@tuti/db";

import { installationApi } from "./github-api";

/** A merged pull request as GitHub lists it, on one of the project's included repositories. */
export type MergedPull = { repoId: number; repo: string; number: number; title: string; url: string; author: string; mergedAt: string };

type Listed = { number: number; title: string; html_url?: string; user?: { login?: string } | null; merged_at?: string | null; updated_at?: string };

/** Pages of 100 read for one repository at most: 2,000 closed pull requests updated since the date asked for. */
const MAX_PAGES = 20;

/** Requests under way at once, of one list or one add: GitHub allows 100 but advises few, and other reads share its limits. */
const AT_ONCE = 5;
/** GitHub's answer for each, AT_ONCE under way, in the order given. Once one fails (a rate limit, say) no more are asked. */
async function together<T, R>(items: T[], ask: (item: T) => Promise<R>): Promise<R[]> {
  const answers: R[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        try {
          answers[i] = await ask(items[i]!);
        } catch (error) {
          next = items.length;
          throw error;
        }
      }
    }),
  );
  return answers;
}

const asMerged = (repo: { repoId: number; fullName: string }, pr: Listed): MergedPull | null =>
  pr.merged_at
    ? {
        repoId: repo.repoId,
        repo: repo.fullName,
        number: pr.number,
        title: pr.title,
        // The page GitHub's webhook names (the running draft's key for it).
        url: pr.html_url ?? `https://github.com/${repo.fullName}/pull/${pr.number}`,
        author: pr.user?.login ?? "",
        mergedAt: pr.merged_at,
      }
    : null;

/** The project's GitHub connection and the repositories it includes; null when GitHub isn't connected. */
const connection = (projectId: string) =>
  prisma.githubInstallation.findUnique({ where: { projectId }, select: { installationId: true, included: { select: { repoId: true, fullName: true }, orderBy: { fullName: "asc" } } } });

/**
 * The pull requests merged on the project's included repositories since `since`, newest first, with the repositories
 * (as named now); null when GitHub isn't connected. Read from GitHub as they are now (titles since edited, ones merged
 * before the app was installed): each repository's closed pull requests, latest updated first, page by page until one
 * was last updated before `since` (merged since then, it was updated since then too), so an early date reaches as far
 * back as it asks. A repository with more than MAX_PAGES pages since then is read as far as they go: `since` is then
 * the latest date every repository was read back to, and only those merged since it are listed.
 */
export async function mergedPullRequests(
  projectId: string,
  since: Date,
): Promise<{ since: Date; pullRequests: MergedPull[]; repos: { repoId: number; fullName: string }[] } | null> {
  const github = await connection(projectId);
  if (!github) {
    return null;
  }
  const api = await installationApi(github.installationId);
  // Only what's shown of each: GitHub's own objects are many KB apiece, and every repository's first page is held at once.
  const read = async (repo: { repoId: number; fullName: string }, page: number) => {
    const listed = await api.get<Listed[]>(`/repos/${repo.fullName}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`);
    return {
      merged: listed.map((pr) => asMerged(repo, pr)).filter((pr): pr is MergedPull => pr !== null && new Date(pr.mergedAt) >= since),
      full: listed.length === 100,
      last: listed.at(-1)?.updated_at,
    };
  };
  // Every repository's first page, a few at once: mostly all there is. The rest one repository after another, a page at a
  // time: an early date is many requests, and the installation's rate limit is shared with everything else Tuti reads
  // from GitHub.
  const firstPages = await together(github.included, (repo) => read(repo, 1));
  const found: MergedPull[] = [];
  let covered = since;
  for (const [i, repo] of github.included.entries()) {
    for (let page = 1; ; page++) {
      const { merged, full, last } = page === 1 ? firstPages[i]! : await read(repo, page);
      found.push(...merged);
      // The last page, or everything from here on was last touched before the date asked for.
      if (!full || last === undefined || new Date(last) < since) {
        break;
      }
      // As far as it's read: everything merged since this one's last touch has been listed.
      if (page === MAX_PAGES) {
        covered = new Date(Math.max(covered.getTime(), new Date(last).getTime()));
        break;
      }
    }
  }
  return {
    since: covered,
    pullRequests: found.filter((pr) => new Date(pr.mergedAt) >= covered).sort((a, b) => b.mergedAt.localeCompare(a.mergedAt)),
    repos: github.included,
  };
}

/**
 * These pull requests of the project's, each by repository and number, as GitHub has them, in the order asked: "unknown"
 * for a repository the project doesn't include or a number it doesn't have, "open" for one that isn't merged. Null when
 * GitHub isn't connected. One installation token for them all, read a few at once (a request names up to 50).
 */
export async function mergedPullRequestsByRef(projectId: string, refs: { repo: string; number: number }[]): Promise<(MergedPull | "unknown" | "open")[] | null> {
  const github = await connection(projectId);
  if (!github) {
    return null;
  }
  const api = await installationApi(github.installationId);
  return together(refs, async ({ repo, number }) => {
    const included = github.included.find((each) => each.fullName.toLowerCase() === repo.toLowerCase());
    const pr = included && (await api.find<Listed>(`/repos/${included.fullName}/pulls/${number}`));
    return included && pr ? (asMerged(included, pr) ?? "open") : "unknown";
  });
}
