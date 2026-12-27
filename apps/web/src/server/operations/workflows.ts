import { type Prisma, prisma } from "@tuti/db";
import { lockProject } from "@tuti/jobs";
import { z } from "zod";

import { MAX_PATTERN_RULES } from "@/lib/spam-rules";
import {
  ACTIONS,
  actionsFor,
  MAX_WORKFLOW_NAME,
  MAX_WORKFLOWS,
  storedWorkflow,
  TRIGGER_KEYS,
  TRIGGERS,
  type WorkflowAction,
  workflowAction,
  workflowActions,
  type WorkflowCondition,
  workflowConditionOutput,
  workflowConditions,
  type WorkflowTrigger,
} from "@/lib/workflows";

import { defineOperation, OperationError } from "./define";

/**
 * Workflows (docs/plan.md, Inbox automation): what the team sets to happen on its own when a user's message arrives.
 * Each trigger has an ordered list of them, which server/inbox-path.ts runs top to bottom. Owners and admins', as the
 * inbox's other settings are.
 */

const workflowId = z.string().min(1).max(64).describe("The workflow's id").meta({ examples: ["cm3k9x2ab0001qz8h4f7d2e1c"] });
const position = z.number().int().min(0).max(10_000);

const fields = {
  name: z
    .string()
    .trim()
    .min(1, "Name is required")
    .max(MAX_WORKFLOW_NAME)
    .describe("Its name, as the conversation's Activity names it")
    .meta({ examples: ["Enterprise first"] }),
  trigger: z
    .enum(TRIGGER_KEYS)
    .describe(
      "When it runs: `conversation_started` (a user's first message, once per conversation, after the spam filter passed it) `user_replied` (every later message from the user, one that reopens a closed conversation included; never one written while the conversation is in Spam), or `about_to_hand_over` (each time the conversation would go to the team: the user asked for a person, the AI is off, a file the AI can't read, or too many automated replies)",
    )
    .meta({ examples: ["conversation_started"] }),
  conditions: workflowConditions
    .describe(
      "Who it's for, checked each time it runs, all of which must match (up to 10), or none for everyone: the conversation's person is in a reader group (`in_group`), or one of its texts matches (`match`: the sender, the subject, the user's message, the addresses its first email was sent to). Only a conversation with one of your app's users (`user` in conversations.create, their signed-in widget, or their email where DMARC passed) is in their groups; one with an address alone, or a signed-out visitor, is in none, unless `signedOut`",
    )
    .meta({ examples: [[{ kind: "match", field: "subject", matcher: "contains", value: "refund" }, { kind: "in_group", group: "enterprise" }]] }),
  actions: workflowActions
    .describe(
      "What it does, in order, at least one, from those its trigger offers. `mark_priority` (the two message triggers) marks the conversation priority, and the next workflow in the list still runs. For `about_to_hand_over`: `reply_text` replies with its `text` as the AI, once per conversation (emailed only where the address is proven; with `translate`, in the user's language where the conversation is translated; the app's editor sets it on for a new one), and `dont_hand_over` keeps the conversation with the AI and ends the list; past the automated replies' hourly cap neither does anything",
    )
    .meta({ examples: [[{ kind: "mark_priority" }]] }),
  enabled: z.boolean().describe("Whether it's on: one that's off never runs").meta({ examples: [true] }),
  signedOut: z
    .boolean()
    .describe(
      `Whether its \`in_group\` conditions also take a conversation with no user (a signed-out visitor, an address alone) by its address, which nobody verified: the groups of your app's user with that address. Only where every action is ${(Object.keys(ACTIONS) as WorkflowAction["kind"][]).filter((kind) => ACTIONS[kind].signedOut).map((kind) => `\`${kind}\``).join(" or ")}, which give whoever typed the address nothing but whether it's in the group (what they get tells them); off unless set`,
    )
    .meta({ examples: [true] }),
};

const workflowOutput = z
  .object({
    id: workflowId,
    name: z.string().describe("Its name, as the conversation's Activity names it").meta({ examples: ["Enterprise first"] }),
    trigger: z.enum(TRIGGER_KEYS).describe("When it runs: `conversation_started` (a user's first message), `user_replied` (every later one) or `about_to_hand_over` (each time it would go to the team)").meta({ examples: ["conversation_started"] }),
    position: z.number().int().describe("Its place in its trigger's list, 0 first: the list runs top to bottom").meta({ examples: [0] }),
    enabled: fields.enabled,
    signedOut: fields.signedOut,
    conditions: z
      .array(workflowConditionOutput)
      .describe("Who it's for, all of which must match: the conversation's person is in a reader group, or one of its texts matches; none for everyone")
      .meta({ examples: [[{ kind: "in_group", group: "enterprise" }]] }),
    actions: z
      .array(workflowAction)
      .describe("What it does, in order")
      .meta({ examples: [[{ kind: "mark_priority" }]] }),
  })
  .meta({ id: "Workflow", description: "A workflow: when its trigger's moment comes for a conversation whose person its conditions match, its actions run" });

const select = { id: true, name: true, trigger: true, position: true, enabled: true, signedOut: true, conditions: true, actions: true } satisfies Prisma.WorkflowSelect;
type Row = Prisma.WorkflowGetPayload<{ select: typeof select }>;

type View = Omit<Row, "trigger" | "conditions" | "actions"> & { trigger: WorkflowTrigger; conditions: WorkflowCondition[]; actions: WorkflowAction[] };

/**
 * A workflow as the API returns it, or null for one this release can't read (a later release's trigger, condition or
 * action, while a deploy overlaps the two): to this release's API it isn't there, as it isn't to its engine. It keeps
 * its place in its list all the same.
 */
function view(row: Row): View | null {
  const stored = storedWorkflow(row);
  if (!stored) {
    return null;
  }
  // A set reply stored without `translate` is sent as written: it says so.
  const actions = stored.actions.map((action) => (action.kind === "reply_text" ? { ...action, translate: action.translate ?? false } : action));
  return { ...row, trigger: row.trigger as WorkflowTrigger, conditions: stored.conditions, actions, signedOut: stored.signedOut };
}


const notFound = () => new OperationError(404, "not_found", "There's no workflow with that id");

/** One of the project's workflows, or 404. */
async function found(tx: Prisma.TransactionClient, projectId: string, id: string) {
  const row = await tx.workflow.findFirst({ where: { id, projectId }, select });
  const workflow = row && view(row);
  if (!workflow) {
    throw notFound();
  }
  return workflow;
}

/** A trigger's list, top to bottom. */
const listOf = (tx: Prisma.TransactionClient, projectId: string, trigger: string) =>
  tx.workflow.findMany({ where: { projectId, trigger }, orderBy: [{ position: "asc" }, { id: "asc" }], select: { id: true } });

/** Numbers a list's workflows 0, 1, … in the order of `ids`, in one statement. */
async function renumber(tx: Prisma.TransactionClient, ids: string[]) {
  await tx.$executeRaw`
    UPDATE "workflow" w SET "position" = n.place - 1
    FROM unnest(${ids}::text[]) WITH ORDINALITY AS n(id, place)
    WHERE w.id = n.id`;
}

/**
 * Refuses what a workflow can't be made of: an action its trigger doesn't offer, a group the project doesn't have,
 * signed-out visitors with an action that gives them something (`signedOut` and `allActions`: what it will be). Only
 * of what it's given: a change that leaves the conditions as they are isn't refused for them.
 * Call it with the project locked: groups.delete locks it too, so a group is here or the workflow isn't saved for it.
 */
async function check(
  tx: Prisma.TransactionClient,
  projectId: string,
  workflow: { id?: string; trigger: WorkflowTrigger; conditions?: WorkflowCondition[]; actions?: WorkflowAction[]; signedOut: boolean; allActions: WorkflowAction[] },
) {
  const offered = actionsFor(workflow.trigger);
  const other = workflow.actions?.find((action) => !offered.includes(action.kind));
  if (other) {
    throw new OperationError(400, "invalid_input", `“${TRIGGERS[workflow.trigger]}” doesn't offer ${ACTIONS[other.kind].label}`);
  }
  const giving = workflow.signedOut && workflow.allActions.find((action) => !ACTIONS[action.kind].signedOut);
  if (giving) {
    throw new OperationError(400, "invalid_input", `Signed-out visitors can't be included in a workflow that does ${ACTIONS[giving.kind].label}: anyone can type a member's address`);
  }
  const keys = (workflow.conditions ?? []).flatMap((condition) => (condition.kind === "in_group" ? [condition.group] : []));
  const groups = await tx.readerGroup.findMany({ where: { projectId, key: { in: keys } }, select: { key: true } });
  const missing = keys.find((key) => !groups.some((group) => group.key === key));
  if (missing !== undefined) {
    throw new OperationError(400, "invalid_input", `There's no group “${missing}”: add it in Settings → User data first`);
  }
  // Patterns cost the most to match, on every message: the project's workflows hold as many as its spam filter does.
  const patterns = (conditions: WorkflowCondition[]) => conditions.filter((condition) => condition.kind === "match" && condition.matcher === "pattern").length;
  const adding = patterns(workflow.conditions ?? []);
  if (adding > 0) {
    const others = await tx.workflow.findMany({ where: { projectId, ...(workflow.id && { id: { not: workflow.id } }) }, select: { conditions: true } });
    const held = others.reduce((sum, row) => sum + patterns(workflowConditions.safeParse(row.conditions).data ?? []), 0);
    if (held + adding > MAX_PATTERN_RULES) {
      throw new OperationError(409, "too_many", `Workflows hold up to ${MAX_PATTERN_RULES} pattern conditions: remove some first`);
    }
  }
}

/** A list is full: each of the project's messages runs it. */
function full(count: number, trigger: WorkflowTrigger) {
  if (count >= MAX_WORKFLOWS) {
    throw new OperationError(409, "conflict", `“${TRIGGERS[trigger]}” has ${MAX_WORKFLOWS} workflows already: delete one first`);
  }
}

/** The project's workflows, each trigger's list top to bottom, the triggers in the path's order. */
export async function workflowsOf(projectId: string) {
  const rows = await prisma.workflow.findMany({ where: { projectId, trigger: { in: TRIGGER_KEYS } }, orderBy: [{ position: "asc" }, { id: "asc" }], select });
  return TRIGGER_KEYS.flatMap((trigger) => rows.filter((row) => row.trigger === trigger)).flatMap((row) => view(row) ?? []);
}

/**
 * Internal: the reader groups' keys and names, by name, for Settings → Workflows' pages (a workflow's "If" names them).
 * Not groups.list: that counts each group's readers, which these pages never show, and they read again after every save.
 */
export const getWorkflowGroups = defineOperation({
  name: "settings.workflowGroups",
  title: "Get the groups for workflows",
  summary: "Settings → Workflows: each reader group's key and name, by name.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "admin",
  input: z.object({}),
  output: z.object({ groups: z.array(z.object({ key: z.string(), name: z.string() })) }),
  run: async ({ projectId }) => ({
    groups: await prisma.readerGroup.findMany({ where: { projectId }, orderBy: [{ name: "asc" }, { key: "asc" }], select: { key: true, name: true } }),
  }),
});

export const listWorkflows = defineOperation({
  name: "workflows.list",
  title: "List workflows",
  summary:
    "List the inbox's workflows: what the team set to happen on its own when a user's message arrives. Each trigger has a list, run once, top to bottom, for each message; they come in that order, `conversation_started`'s first.",
  method: "GET",
  path: "/workflows",
  scope: "read",
  access: "admin",
  input: z.object({}),
  output: z.object({ workflows: z.array(workflowOutput).describe("The workflows, each trigger's list top to bottom") }).describe("The inbox's workflows"),
  run: async ({ projectId }) => ({ workflows: await workflowsOf(projectId) }),
});

export const getWorkflow = defineOperation({
  name: "workflows.get",
  title: "Get a workflow",
  summary: "Get one of the inbox's workflows by its id.",
  method: "GET",
  path: "/workflows/{id}",
  scope: "read",
  access: "admin",
  input: z.object({ id: workflowId }),
  output: workflowOutput.describe("The workflow"),
  run: async ({ projectId }, { id }) => found(prisma, projectId, id),
});

export const createWorkflow = defineOperation({
  name: "workflows.create",
  title: "Create a workflow",
  summary:
    "Add a workflow to the inbox, last in its trigger's list (workflows.move places it). When a user's message arrives, the trigger's workflows that are on run top to bottom; each run is a row in the conversation's Activity (conversations.activity): every workflow checked and what it did.",
  method: "POST",
  path: "/workflows",
  scope: "write",
  access: "admin",
  errors: [409],
  input: z.object({
    name: fields.name,
    trigger: fields.trigger,
    conditions: fields.conditions.default([]),
    actions: fields.actions,
    enabled: fields.enabled.default(true).describe("Whether it's on (the default): one that's off never runs"),
    signedOut: fields.signedOut.optional(),
  }),
  example: { name: "Enterprise first", trigger: "conversation_started", conditions: [{ kind: "in_group", group: "enterprise" }], actions: [{ kind: "mark_priority" }] },
  output: workflowOutput.describe("The new workflow"),
  run: async ({ projectId }, input) =>
    // Under the project's lock: workflows made at once get places one after the other.
    prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      await check(tx, projectId, { ...input, signedOut: !!input.signedOut, allActions: input.actions });
      const count = await tx.workflow.count({ where: { projectId, trigger: input.trigger } });
      full(count, input.trigger);
      const created = await tx.workflow.create({ data: { projectId, ...input, position: count }, select: { id: true } });
      return found(tx, projectId, created.id);
    }),
});

export const updateWorkflow = defineOperation({
  name: "workflows.update",
  title: "Update a workflow",
  summary:
    "Change a workflow; what's left out stays. Given another trigger, it goes last in that trigger's list. Messages it already ran for aren't run again.",
  method: "PATCH",
  path: "/workflows/{id}",
  scope: "write",
  access: "admin",
  errors: [409],
  input: z.object({
    id: workflowId,
    name: fields.name.optional(),
    trigger: fields.trigger.optional(),
    conditions: fields.conditions.optional().describe("All of its conditions, in place of those it has (see workflows.create); none for everyone"),
    actions: fields.actions.optional().describe("All of its actions, in place of those it has (see workflows.create)"),
    enabled: fields.enabled.optional(),
    signedOut: fields.signedOut.optional(),
  }),
  example: { enabled: false },
  output: workflowOutput.describe("The workflow as it is now"),
  run: async ({ projectId }, { id, ...input }) =>
    prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      const current = await found(tx, projectId, id);
      const trigger = input.trigger ?? current.trigger;
      const moved = trigger !== current.trigger;
      // What changes is checked, the actions it keeps against another trigger too. Not the conditions it keeps: one
      // whose group is gone (deleted through the release before, which doesn't refuse that) can still be turned off.
      await check(tx, projectId, {
        id,
        trigger,
        conditions: input.conditions,
        actions: input.actions ?? (moved ? current.actions : undefined),
        signedOut: input.signedOut ?? current.signedOut,
        allActions: input.actions ?? current.actions,
      });
      const last = moved ? await tx.workflow.count({ where: { projectId, trigger } }) : current.position;
      if (moved) {
        full(last, trigger);
      }
      // Signed-out visitors as it reads now, written each time: a row the release before changed may still say so for
      // actions that don't allow it, which would come back with actions that do.
      await tx.workflow.update({ where: { id }, data: { ...input, signedOut: input.signedOut ?? current.signedOut, position: last } });
      if (moved) {
        // The list it left closes up.
        await renumber(tx, (await listOf(tx, projectId, current.trigger)).map((row) => row.id));
      }
      return found(tx, projectId, id);
    }),
});

export const moveWorkflow = defineOperation({
  name: "workflows.move",
  title: "Move a workflow",
  summary: "Move a workflow within its trigger's list; the others keep their order around it. The list runs top to bottom.",
  method: "POST",
  path: "/workflows/{id}/move",
  scope: "write",
  access: "admin",
  input: z.object({ id: workflowId, position: position.optional().describe("Its place in the list, 0 first; left out, last").meta({ examples: [0] }) }),
  example: { position: 0 },
  output: workflowOutput.describe("The workflow, moved"),
  run: async ({ projectId }, input) =>
    // Under the project's lock: moves at the same time renumber one after the other, never over each other.
    prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      const { id, trigger } = await found(tx, projectId, input.id);
      const ids = (await listOf(tx, projectId, trigger)).map((row) => row.id).filter((other) => other !== id);
      ids.splice(Math.min(input.position ?? ids.length, ids.length), 0, id);
      await renumber(tx, ids);
      return found(tx, projectId, id);
    }),
});

export const deleteWorkflow = defineOperation({
  name: "workflows.delete",
  title: "Delete a workflow",
  summary: "Delete a workflow. Its rows in conversations' Activity stay as they were, and so does what it changed.",
  method: "DELETE",
  path: "/workflows/{id}",
  scope: "write",
  access: "admin",
  input: z.object({ id: workflowId }),
  output: z.object({ deleted: z.string().describe("The deleted workflow's id").meta({ examples: ["cm3k9x2ab0001qz8h4f7d2e1c"] }) }).describe("The workflow is gone"),
  run: async ({ projectId }, { id }) => {
    await prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      const { trigger } = await found(tx, projectId, id);
      await tx.workflow.delete({ where: { id } });
      // Its list closes up.
      await renumber(tx, (await listOf(tx, projectId, trigger)).map((row) => row.id));
    });
    return { deleted: id };
  },
});
