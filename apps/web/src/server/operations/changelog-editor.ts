import { z } from "zod";

import { MAX_ADDED_PULL_REQUESTS, MAX_PICKED_PULL_REQUESTS } from "@/lib/added-pull-requests";

import { COVER_DESIGNS } from "../cover-card";
import { searchPosts } from "../post-lists";
import { addChangelogPullRequests, addedAnalysisCost, composeCover, listMissingChanges, publishChangelogEntry, setGeneratedCover } from "./changelog";
import { defineOperation, OperationError, runOperation } from "./define";

/** The team's changelog editor: what its dialogs read, and Publish with the cover picked in its dialog. */

const STATUSES = ["OPEN", "UNDER_REVIEW", "PLANNED", "IN_PROGRESS", "COMPLETED", "CLOSED"] as const;

/** "Link post…" beside an entry: the planned, in-progress and completed posts for what's typed; sample ones for a sample entry, the others for the rest. */
export const findChangelogPosts = defineOperation({
  name: "changelog.findPosts",
  title: "Find posts an entry completes",
  summary: "The project's planned, in-progress and completed posts matching what's typed in an entry's Link post.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({ q: z.string().max(200).default(""), sample: z.boolean().default(false) }),
  output: z.object({
    posts: z.array(z.object({ id: z.string(), number: z.number().int(), title: z.string(), voteCount: z.number().int(), status: z.enum(STATUSES) })),
  }),
  run: async ({ projectId }, { q, sample }) => ({
    posts: await searchPosts(projectId, q, { status: { in: ["PLANNED", "IN_PROGRESS", "COMPLETED"] }, sample }),
  }),
});

/** "Add changes…": the merged pull requests no entry has (changelog.missingChanges), and what adding them costs. */
export const getChangelogAddChanges = defineOperation({
  name: "changelog.addChanges",
  title: "Read what Add changes lists",
  summary: "The merged pull requests no changelog entry has, and the credits analysing each added one costs.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({}),
  output: listMissingChanges.output.extend({ cost: z.object({ each: z.number().nullable(), balance: z.number() }).nullable() }),
  run: async (context) => {
    const [found, cost] = await Promise.all([runOperation(listMissingChanges, context, {}), addedAnalysisCost(context.projectId)]);
    return { ...found, cost };
  },
});

/**
 * Add changes…'s Add: the pull requests ticked, more than one changelog.addPullRequests takes, in its batches into the
 * same running draft. A batch refused after others went in isn't a failure (they stay): its reason is `refused`, with
 * how many were added; refused before any, it's refused.
 */
export const addPickedPullRequests = defineOperation({
  name: "changelog.addPicked",
  title: "Add the pull requests ticked in Add changes",
  summary: "Add the merged pull requests ticked in the editor's Add changes to the running draft, in batches.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "team",
  input: z.object({
    pullRequests: z
      .array(z.object({ repo: z.string().max(200), number: z.number().int().positive() }))
      .min(1, "Pick a pull request to add")
      .max(MAX_PICKED_PULL_REQUESTS, `Add up to ${MAX_PICKED_PULL_REQUESTS} pull requests at a time`),
  }),
  output: z.object({ number: z.number().nullable(), added: z.number(), refused: z.string().optional() }),
  run: async (context, { pullRequests }) => {
    let number: number | null = null;
    let added = 0;
    for (let i = 0; i < pullRequests.length; i += MAX_ADDED_PULL_REQUESTS) {
      try {
        const done = await runOperation(addChangelogPullRequests, context, { pullRequests: pullRequests.slice(i, i + MAX_ADDED_PULL_REQUESTS) });
        number = done.number ?? number;
        added += done.added.length;
      } catch (error) {
        if (added > 0 && error instanceof OperationError) {
          return { number, added, refused: error.message };
        }
        throw error;
      }
    }
    return { number, added };
  },
});

/**
 * The editor's Publish (changelog.publish). With `cover` (the design picked in its dialog, for an entry with no cover),
 * that cover is composed and set first, or with `coverImage` the image generated there (images.generate), only while
 * the entry still has none (one a teammate added since the dialog opened stays, and an entry published meanwhile is
 * left as it went out); if it can't be, nothing is published.
 */
export const publishChangelogWithCover = defineOperation({
  name: "changelog.publishWithCover",
  title: "Publish an entry with a cover",
  summary: "Publish a changelog entry from its editor, composing the cover picked for it first where it has none.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "team",
  input: publishChangelogEntry.input.extend({ cover: z.enum(COVER_DESIGNS).optional(), coverImage: z.string().trim().min(1).max(100).optional() }),
  output: z.object({}),
  run: async (context, { cover, coverImage, ...publish }) => {
    if (coverImage !== undefined) {
      await setGeneratedCover(context, publish.number, coverImage);
    } else if (cover !== undefined) {
      await composeCover(context, { number: publish.number, design: cover }, { ifBare: true }).catch((error: unknown) => {
        // Picked for them unless they chose: say how to publish without it.
        if (error instanceof OperationError && error.code === "no_room") {
          throw new OperationError(409, "no_room", `${error.message}. Pick No cover to publish without one.`);
        }
        throw error;
      });
    }
    await runOperation(publishChangelogEntry, context, publish);
    return {};
  },
});
