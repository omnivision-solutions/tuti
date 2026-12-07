import { z } from "zod";

import { publishCodeChangeActionNow, stopCodeChangeAction } from "./code-changes";
import { type Context, defineOperation, OperationError, runOperation } from "./define";

/**
 * Publish now and Stop on scheduled updates, one or several at once (the review page's one; a change's on Home): each
 * through codeChangeActions.publishNow or .stop. Of several, one that went out (or was stopped) meanwhile is skipped,
 * not the end of it.
 */

const ids = z.array(z.string().min(1).max(100)).min(1).max(100);
const gone = () => new OperationError(409, "not_scheduled", "None of them is scheduled any more: they went out, or someone stopped them");

export const publishScheduledNow = defineOperation({
  name: "codeChangeActions.publishSeveralNow",
  title: "Publish scheduled updates now",
  summary: "Scheduled updates applied at once, by whoever asks.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "team",
  input: z.object({ ids }),
  output: z.object({}),
  run: async (context: Context, { ids }) => {
    // So is an article edit that can't go now (past the plan's published articles, held by another edit to its article
    // waiting, or its article unpublished since), or any update whose product is off: it waits saying why, and is told
    // after the rest went.
    let done = 0;
    const waiting: OperationError[] = [];
    for (const id of ids) {
      try {
        await runOperation(publishCodeChangeActionNow, context, { id });
        done++;
      } catch (error) {
        if (ids.length > 1 && error instanceof OperationError && ["article_limit", "held", "draft", "product_off"].includes(error.code)) {
          waiting.push(error);
        } else if (!(error instanceof OperationError && error.code === "not_scheduled" && ids.length > 1)) {
          throw error;
        }
      }
    }
    if (waiting.length > 0) {
      const what = waiting.some((error) => error.code === "product_off") ? ["An update", "updates"] : ["An article edit", "article edits"];
      const edits = waiting.length === 1 ? `${what[0]} waits` : `${waiting.length} ${what[1]} wait`;
      // Only what this click published: others skipped may have gone out by themselves meanwhile, or been stopped.
      const went = done > 0 ? `; ${done} other ${done === 1 ? "update" : "updates"} went out now` : "";
      // The plan's limit first, when one hit it: it's the way out for the others held behind it too.
      const why = waiting.find((error) => error.code === "article_limit") ?? waiting[0]!;
      throw new OperationError(why.status, why.code, `${edits}${went}. ${why.message}`);
    }
    if (done === 0) {
      throw gone();
    }
    return {};
  },
});

export const stopScheduled = defineOperation({
  name: "codeChangeActions.stopSeveral",
  title: "Stop scheduled updates",
  summary: "Scheduled updates wait for the team instead.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "team",
  input: z.object({ ids }),
  output: z.object({}),
  run: async (context: Context, { ids }) => {
    let done = 0;
    for (const id of ids) {
      try {
        await runOperation(stopCodeChangeAction, context, { id });
        done++;
      } catch (error) {
        if (!(error instanceof OperationError && error.code === "not_scheduled" && ids.length > 1)) {
          throw error;
        }
      }
    }
    if (done === 0) {
      throw gone();
    }
    return {};
  },
});
