import { CircleCheckIcon, ClockIcon, MessageSquareIcon, SparklesIcon, ZapIcon } from "lucide-react";
import { expect, test } from "vitest";

import { tellEvent } from "@/lib/conversation-events";

import { span, steps, untilNow } from "./conversation-activity";

const event = (over: Partial<Parameters<typeof steps>[0]>): Parameters<typeof steps>[0] => ({
  id: "e1",
  kind: "status",
  actor: "teammate",
  who: "Olive Owner",
  text: "closed it",
  detail: null,
  workflows: [],
  reason: null,
  createdAt: "2026-12-08T10:00:00.000Z",
  ...over,
});

test("each step is one line: a run as the workflows that matched, the spam filter as its verdict, the rest as their sentence", () => {
  const run = event({
    kind: "workflows_ran",
    actor: "workflow",
    who: "A conversation starts",
    text: "ran",
    workflows: [
      { name: "No LTDs support", matched: true, what: "handed it to the team" },
      { name: "Enterprise goes first", matched: false, what: "didn't match (not in Enterprise)" },
    ],
  });
  // Its detail is what that workflow did.
  expect(steps(run).map((step) => [step.text, step.detail])).toEqual([["“No LTDs support” ran", "handed it to the team"]]);
  // None matched: nothing to show.
  expect(steps({ ...run, workflows: [run.workflows[1]!] })).toEqual([]);
  // "About to go to a person": why, as the AI's step, above the workflows'.
  const handover = { ...run, who: "A conversation is about to go to a person", reason: "no_answer" };
  expect(steps(handover).map((step) => [step.text, step.icon])).toEqual([
    ["The AI couldn't answer from the docs", SparklesIcon],
    ["“No LTDs support” ran", ZapIcon],
  ]);
  expect(steps({ ...handover, reason: "answer_failed" })[0]!.text).toBe("The AI's answer failed");
  // In the look of whoever it came from: the person asking, Tuti's cap.
  expect(steps({ ...handover, reason: "user_asked" })[0]!.icon).toBe(MessageSquareIcon);
  expect(steps({ ...handover, reason: "too_many_replies" })[0]!.icon).toBe(ClockIcon);
  // None matched: the handover's step says why.
  expect(steps({ ...handover, workflows: [run.workflows[1]!] })).toEqual([]);
  expect(steps(event({ kind: "spam_filter", actor: "spam_filter", who: "Spam filter", text: "let it through" })).map((step) => step.text)).toEqual(["Spam check passed"]);
  expect(steps(event({ kind: "spam_filter", actor: "spam_filter", who: "Spam filter", text: "filed it as spam" })).map((step) => step.text)).toEqual(["Spam filter filed it as spam"]);
  expect(steps(event({ kind: "handed_over", actor: "tuti", who: null, text: "Handed to the team" })).map((step) => step.text)).toEqual(["Handed to the team"]);
  expect(steps(event({})).map((step) => step.text)).toEqual(["Olive Owner closed it"]);
});

test("the time between steps, short", () => {
  expect([2_000, 40_000, 3 * 60_000, 6 * 3_600_000, 2 * 86_400_000].map(span)).toEqual(["2 s", "40 s", "3 min", "6 h", "2 d"]);
});

test("the wait down to now counts from their oldest unanswered message, not the last step", () => {
  const at = Date.parse("2026-12-08T16:00:00.000Z");
  // They wrote at 10:00; a teammate assigned it at 15:55.
  expect(untilNow(at, "2026-12-08T15:55:00.000Z", "2026-12-08T10:00:00.000Z")).toBe("Waiting for a reply · 6 h");
  expect(untilNow(at, "2026-12-08T15:55:00.000Z", null)).toBe("5 min");
});

test("Tuti closing what the AI answered is one line, with the days as set", () => {
  const closed = (afterDays: number) => {
    const told = tellEvent({ kind: "status", actor: "tuti", actorId: null, actorName: null, details: { status: "closed", afterDays } }, new Map())!;
    return steps(event({ actor: "tuti", who: told.who, text: told.text, detail: told.detail })).map((step) => [step.text, step.detail]);
  };
  expect(closed(3)).toEqual([["Closed · no reply 3 days after the AI's answer", null]]);
  expect(closed(1)).toEqual([["Closed · no reply 1 day after the AI's answer", null]]);
});

test("the AI closing an automated message is its step, with a check, and says why in its detail", () => {
  const closed = (automated: "email" | "message") => {
    const told = tellEvent({ kind: "status", actor: "ai", actorId: null, actorName: null, details: { status: "closed", automated } }, new Map())!;
    return steps(event({ actor: "ai", who: told.who, text: told.text, detail: told.detail })).map((step) => [step.text, step.detail, step.icon, step.tint]);
  };
  const ai = "bg-status-planned/15 text-status-planned";
  expect(closed("email")).toEqual([["Closed by the AI", "No reply needed · an automated email", CircleCheckIcon, ai]]);
  expect(closed("message")).toEqual([["Closed by the AI", "No reply needed · an automated message", CircleCheckIcon, ai]]);
});
