import { z } from "zod";

import { matchText } from "./match-text";
import { MAX_PATTERN, SPAM_RULE_MATCHER_KEYS, SPAM_RULE_MATCHERS, type SpamRuleField, type SpamRuleMatcher, spamRuleValue } from "./spam-rules";

/**
 * Workflows (docs/plan.md, Inbox automation): what the team sets to happen on its own in the inbox. A workflow is a
 * name, a trigger, conditions and ordered actions, with a place in its trigger's list. Here: what one can be made of,
 * for the API and the editor. server/inbox-path.ts runs them.
 */

/**
 * The moments a workflow can be for, in the path's order, as the team reads them. The first two never come for the same
 * message. Stored as text (`workflow.trigger`), so a new moment ("About to go to a person") is one more line here.
 */
export const TRIGGERS = {
  conversation_started: "A conversation starts",
  user_replied: "A user replies",
  about_to_hand_over: "A conversation is about to go to a person",
} as const;
export type WorkflowTrigger = keyof typeof TRIGGERS;

/** When each trigger fires, as the editor says under its choice. */
export const TRIGGER_HINTS: Record<WorkflowTrigger, string> = {
  conversation_started: "On a user's first message, once per conversation, after the spam filter lets it through.",
  user_replied: "On every later message from the user, one that reopens a closed conversation too.",
  about_to_hand_over: "Each time a conversation would go to your team, with the reason.",
};

/**
 * Why a conversation is about to go to a person, as its Activity says it. "The AI is off" is every conversation the AI
 * doesn't answer: off for the channel, or unavailable (no AI on the server, no published articles, out of credits, past
 * the hourly question limits, a private portal not letting its user in); "the AI's answer failed" is one it tried to
 * answer and didn't (the model or the media storage failing, or 10 minutes gone by); "a file the AI can't read" is a
 * widget message's file other than an image, or an image it couldn't decode; "too many automated replies" is the cap
 * (AUTOMATED_REPLIES_PER_HOUR), where nothing can keep it from the team. "Straight to a person" is a workflow's action,
 * which hands it over without the AI or the list.
 */
export const HANDOVER_REASONS = {
  user_asked: "the user asked for a person",
  no_answer: "the AI couldn't answer from the docs",
  off_limits: "an off-limits topic",
  ai_off: "the AI is off",
  answer_failed: "the AI's answer failed",
  unreadable_file: "a file the AI can't read",
  too_many_replies: "too many automated replies",
  straight_to_person: "a workflow sent it straight to a person",
} as const;
export type HandoverReason = keyof typeof HANDOVER_REASONS;

/**
 * Automated replies (the AI's and the workflows' set replies, together) a conversation gets in an hour: past them it gets
 * none, and goes to the team, so two machines never answer each other for long.
 */
export const AUTOMATED_REPLIES_PER_HOUR = 5;
export const MAX_WORKFLOW_REPLY = 1000;
export const TRIGGER_KEYS = Object.keys(TRIGGERS) as [WorkflowTrigger, ...WorkflowTrigger[]];

/** How many workflows a trigger's list holds: each of the project's messages runs it. */
export const MAX_WORKFLOWS = 50;
export const MAX_WORKFLOW_ACTIONS = 10;
export const MAX_WORKFLOW_NAME = 100;

/**
 * The text fields a `match` condition reads, as the spam filter's block rules read them (lib/spam-rules.ts): listed
 * here, so a field added there for the rules alone isn't one here.
 */
export const MATCH_FIELDS = ["sender_domain", "sender_address", "sender_name", "subject", "body", "subject_or_body", "sent_to"] as const satisfies readonly SpamRuleField[];
export type MatchField = (typeof MATCH_FIELDS)[number];
export const MAX_MATCH_VALUE = 200;
export const MAX_WORKFLOW_CONDITIONS = 10;

/** What a match condition's value must be, once kept as a rule keeps it: null where it's fine. */
export function matchValueProblem(matcher: SpamRuleMatcher, field: MatchField, value: string): string | null {
  if (!value) {
    return "Enter a value";
  }
  // "is" compares the whole: only a domain, or an address, can ever match one of these. The domain's shape only (the
  // spam filter's check also asks the public suffix list, too big for the editor's page): labels that don't start or end
  // with a hyphen, the last with a letter in it.
  if (matcher === "is" && field === "sender_domain" && !/^(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?=[\p{N}-]*\p{L})[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?$/u.test(value)) {
    return "Enter a domain, like acme.example";
  }
  if (matcher === "is" && (field === "sender_address" || field === "sent_to") && !z.email().safeParse(value).success) {
    return "Enter an address, like kim@acme.example";
  }
  if (matcher === "pattern") {
    // As it's matched, folded: one character can become many.
    if ([...value.normalize("NFKC")].length > MAX_PATTERN) {
      return `Keep a pattern under ${MAX_PATTERN} characters`;
    }
    return /[^*?\s]/.test(value.normalize("NFKC")) ? null : "Add something besides * and ?";
  }
  if (matcher === "contains" && (field === "subject" || field === "body" || field === "subject_or_body")) {
    return matchText(value) ? null : "Add a word";
  }
  return null;
}

const matchShape = {
  kind: z.literal("match").describe("`match`: a text of the conversation matches, as the spam filter's block rules match").meta({ examples: ["match"] }),
  field: z
    .enum(MATCH_FIELDS)
    .describe(
      "What it reads: `sender_domain`, `sender_address` (only where the spam filter takes the address as the sender's: one of your app's users, a verified account, or an email whose DMARC check didn't fail, a domain without a DMARC record included; never an address a signed-out visitor typed or the API gave), `sender_name`, `subject` (the conversation's), `body` (the user's message it runs for), `subject_or_body`, or `sent_to` (the To and Cc of the email that started the conversation, for conversations started from this release on: one started earlier has none)",
    )
    .meta({ examples: ["subject"] }),
  matcher: z
    .enum(SPAM_RULE_MATCHER_KEYS)
    .describe(
      `How, ignoring case: ${SPAM_RULE_MATCHER_KEYS.map((key) => `\`${key}\` (${SPAM_RULE_MATCHERS[key]})`).join(", ")}. A sender_domain that "is" a domain is its subdomains too; "contains" on the subject or body matches whole words; a pattern has * (any characters) and ? (any one), never a regex, up to ${MAX_PATTERN} characters`,
    )
    .meta({ examples: ["contains"] }),
  value: z.string().trim().max(MAX_MATCH_VALUE, `Keep it under ${MAX_MATCH_VALUE} characters`).describe("What it compares with").meta({ examples: ["refund"] }),
};

/** The conditions, each kind with its own schema: the list grows. */
const CONDITIONS = {
  in_group: z.object({
    kind: z.literal("in_group").describe("`in_group`: the conversation's person is in a reader group").meta({ examples: ["in_group"] }),
    group: z.string().trim().toLowerCase().min(1).max(50).describe("The reader group's key (groups.list)").meta({ examples: ["enterprise"] }),
  }),
  // Its value kept as a block rule keeps it (addresses and domains lowercase, "@acme.example" the domain).
  match: z.object(matchShape).transform((input, ctx) => {
    const value = spamRuleValue(input.field, input.value);
    const problem = matchValueProblem(input.matcher, input.field, value);
    if (problem) {
      ctx.addIssue({ code: "custom", message: problem, path: ["value"] });
      return z.NEVER;
    }
    return { ...input, value };
  }),
};

export const workflowCondition = z.discriminatedUnion("kind", [CONDITIONS.in_group, CONDITIONS.match]);
export type WorkflowCondition = z.output<typeof workflowCondition>;
/** A condition as the API returns it: what's stored, already checked. */
export const workflowConditionOutput = z.discriminatedUnion("kind", [CONDITIONS.in_group, z.object(matchShape)]);

/** A workflow's conditions, all of which must match, or none, which is everyone. */
export const workflowConditions = z.array(workflowCondition).max(MAX_WORKFLOW_CONDITIONS, `Up to ${MAX_WORKFLOW_CONDITIONS} conditions`);

/** The actions, each kind with its own schema: the list grows. */
const ACTION_SCHEMAS = {
  mark_priority: z.object({ kind: z.literal("mark_priority").describe("`mark_priority`: marks the conversation priority").meta({ examples: ["mark_priority"] }) }),
  reply_text: z.object({
    kind: z.literal("reply_text").describe("`reply_text` (about_to_hand_over): replies with set text as the AI, once per conversation").meta({ examples: ["reply_text"] }),
    text: z
      .string()
      .trim()
      .min(1, "Write the reply")
      .max(MAX_WORKFLOW_REPLY, `Keep the reply under ${MAX_WORKFLOW_REPLY.toLocaleString("en")} characters`)
      .describe("The reply, as plain text")
      .meta({ examples: ["Thanks! Our team answers Enterprise questions within the hour."] }),
    translate: z
      .boolean()
      .optional()
      .describe(
        "Sent in the user's language where the project translates conversations and theirs is known and isn't the team's (translated once per language and kept; as written if the translation fails). Off unless set (the app's editor sets it on for a new set reply)",
      )
      .meta({ examples: [true] }),
  }),
  straight_to_person: z.object({
    kind: z
      .literal("straight_to_person")
      .describe("`straight_to_person` (conversation_started, user_replied): hands the conversation to the team without the AI, ending the list")
      .meta({ examples: ["straight_to_person"] }),
  }),
  dont_hand_over: z.object({
    kind: z.literal("dont_hand_over").describe("`dont_hand_over` (about_to_hand_over): keeps the conversation with the AI").meta({ examples: ["dont_hand_over"] }),
  }),
};

export const workflowAction = z.discriminatedUnion("kind", [
  ACTION_SCHEMAS.mark_priority,
  ACTION_SCHEMAS.straight_to_person,
  ACTION_SCHEMAS.reply_text,
  ACTION_SCHEMAS.dont_hand_over,
]);
export type WorkflowAction = z.output<typeof workflowAction>;

/**
 * What each action is: which triggers offer it, and whether it's a marking one (the next workflow still runs) or a
 * deciding one (it ends its trigger's list for that message). `did`: what the conversation's Activity says it did, after
 * the workflow's name. `signedOut`: it gives the visitor nothing, so a workflow of only such actions may take a signed-out
 * visitor's groups from the address they typed (anyone can type anyone's: one that marks priority or reaches a person
 * would hand that to whoever types a member's address). What they get still tells them whether the address is in the
 * group, as the editor says. server/inbox-path.ts has what each does.
 */
export const ACTIONS: Record<WorkflowAction["kind"], { label: string; hint: string; triggers: readonly WorkflowTrigger[]; deciding: boolean; did: string; signedOut: boolean }> = {
  mark_priority: {
    label: "Mark priority",
    hint: "Marks the conversation priority. The next workflow still runs.",
    triggers: ["conversation_started", "user_replied"],
    deciding: false,
    did: "marked this priority",
    signedOut: false,
  },
  straight_to_person: {
    label: "Straight to a person",
    hint: "Hands the conversation to your team, without the AI. Ends the list.",
    triggers: ["conversation_started", "user_replied"],
    deciding: true,
    did: "sent it straight to a person",
    signedOut: false,
  },
  reply_text: {
    label: "Reply with set text",
    hint: "Sent as the AI, at most once per conversation.",
    triggers: ["about_to_hand_over"],
    deciding: false,
    did: "replied",
    signedOut: true,
  },
  dont_hand_over: {
    label: "Don't hand over",
    hint: "Keeps the conversation with the AI. Ends the list.",
    triggers: ["about_to_hand_over"],
    deciding: true,
    did: "kept it with the AI",
    signedOut: true,
  },
};

/** A workflow's actions, in the order they run: at least one. */
export const workflowActions = z.array(workflowAction).min(1, "A workflow needs an action").max(MAX_WORKFLOW_ACTIONS, `Up to ${MAX_WORKFLOW_ACTIONS} actions`);

/** The actions a trigger offers, by kind. */
export const actionsFor = (trigger: WorkflowTrigger) =>
  (Object.keys(ACTIONS) as WorkflowAction["kind"][]).filter((kind) => ACTIONS[kind].triggers.includes(trigger));

/** Whether a workflow doing these may include signed-out visitors (ACTIONS' `signedOut`). */
export const signedOutAllowed = (actions: readonly WorkflowAction["kind"][]) => actions.every((kind) => ACTIONS[kind].signedOut);

/**
 * A workflow's conditions and actions as stored, or null when something in them can't be read or isn't its trigger's (a
 * later release's kind, while a deploy overlaps the two): such a workflow doesn't run, rather than run in part.
 * `signedOut` only where its actions allow it.
 */
export function storedWorkflow(workflow: { trigger: string; conditions: unknown; actions: unknown; signedOut?: boolean }): {
  conditions: WorkflowCondition[];
  actions: WorkflowAction[];
  signedOut: boolean;
} | null {
  const conditions = workflowConditions.safeParse(workflow.conditions).data;
  const actions = workflowActions.safeParse(workflow.actions).data;
  const offered = TRIGGER_KEYS.includes(workflow.trigger as WorkflowTrigger) ? actionsFor(workflow.trigger as WorkflowTrigger) : [];
  return conditions && actions?.every((action) => offered.includes(action.kind))
    ? { conditions, actions, signedOut: !!workflow.signedOut && signedOutAllowed(actions.map((action) => action.kind)) }
    : null;
}

