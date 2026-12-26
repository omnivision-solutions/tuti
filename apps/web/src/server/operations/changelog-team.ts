import { prisma } from "@tuti/db";
import { aiPaused, autopilotLines, onlyPullRequestTitles } from "@tuti/jobs";
import { aiEnabled } from "@tuti/shared";
import { z } from "zod";

import { REACTIONS } from "@/lib/reactions";

import { draftToWrite, reactionCounts } from "../changelog-queries";
import { lastingImage } from "../media-urls";
import { defineOperation } from "./define";

const TAGS = ["NEW", "IMPROVED", "FIXED", "BREAKING"] as const;

/**
 * The team's Changelog list: every entry, or those whose title or text has `q`, the drafts first, then the published
 * newest first. Each with its cover (once processed), what it holds and how many reactions it had; how many entries
 * there are in all (with a search); the draft whose release notes wait, and whether Draft with AI is the way into it.
 */
export const getTeamChangelog = defineOperation({
  name: "changelog.team",
  title: "Read the team's Changelog list",
  summary: "The team's changelog entries for its list, drafts first, with a search, their counts and the draft whose notes wait.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({ q: z.string().max(255).optional() }),
  output: z.object({
    entries: z.array(
      z.object({
        number: z.number(),
        title: z.string(),
        tags: z.array(z.enum(TAGS)),
        publishedAt: z.string().nullable(),
        collecting: z.boolean(),
        releasedAt: z.string().nullable(),
        sample: z.boolean(),
        updatedAt: z.string(),
        cover: z.string().nullable(),
        posts: z.number(),
        pullRequests: z.number(),
        comments: z.number(),
        reactions: z.number(),
      }),
    ),
    total: z.number().nullable(),
    ready: z.number().nullable(),
    draftWithAi: z.boolean(),
  }),
  run: async ({ projectId }, input) => {
    const q = input.q?.trim() || undefined;
    // The search as words, as the app's other searches take it: its % and _ aren't patterns.
    const has = q && { contains: q.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const };
    const [found, total, ready] = await Promise.all([
      prisma.changelogEntry.findMany({
        where: { projectId, ...(has && { OR: [{ title: has }, { body: has }] }) },
        orderBy: [{ publishedAt: { sort: "desc", nulls: "first" } }, { updatedAt: "desc" }],
        select: {
          id: true,
          number: true,
          title: true,
          tags: true,
          publishedAt: true,
          collecting: true,
          releasedAt: true,
          sample: true,
          updatedAt: true,
          cover: { select: { id: true, status: true, width: true, height: true } },
          // Its posts as its editor lists them (not merged ones: their votes moved to the post they were merged into).
          // The project said again in each count: without it, Prisma counts every project's rows first.
          _count: { select: { posts: { where: { post: { projectId, duplicateOfId: null } } }, pullRequests: { where: { entry: { projectId } } }, comments: { where: { entry: { projectId } } } } },
        },
      }),
      q ? prisma.changelogEntry.count({ where: { projectId } }) : null,
      // Release notes waiting to be written: the draft the newest release closed, else the running one with merged pull requests.
      draftToWrite(projectId),
    ]);
    const reactions = await reactionCounts(found.filter((e) => e.publishedAt).map((e) => e.id));
    // Draft with AI is the way into the draft whose notes wait while AI can run and its text is still its pull requests'
    // titles or Autopilot's lines (as its editor decides, where Draft with AI then leads); Write it otherwise (and if it
    // was deleted since draftToWrite read it).
    const draftWithAi =
      !!ready &&
      aiEnabled() &&
      !(await aiPaused(projectId)) &&
      (await prisma.changelogEntry
        .findUnique({
          where: { projectId_number: { projectId, number: ready.number } },
          select: { content: true, pullRequests: { select: { repo: true, number: true, title: true, url: true } } },
        })
        .then(async (draft) => draft !== null && onlyPullRequestTitles(draft.content, draft.pullRequests, await autopilotLines(projectId, draft.pullRequests.map((pr) => pr.url)))));
    return {
      entries: found.map((entry) => {
        const counts = entry.publishedAt ? reactions(entry.id) : null;
        return {
          number: entry.number,
          title: entry.title,
          tags: entry.tags,
          publishedAt: entry.publishedAt,
          collecting: entry.collecting,
          releasedAt: entry.releasedAt,
          sample: entry.sample,
          updatedAt: entry.updatedAt,
          cover: lastingImage(entry.cover)?.url ?? null,
          posts: entry._count.posts,
          pullRequests: entry._count.pullRequests,
          comments: entry._count.comments,
          reactions: counts ? REACTIONS.reduce((sum, r) => sum + counts[r], 0) : 0,
        };
      }),
      total,
      ready: ready?.number ?? null,
      draftWithAi,
    };
  },
});
