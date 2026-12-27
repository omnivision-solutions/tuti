import { prisma } from "@tuti/db";
import { expect, test } from "vitest";

import { MAX_WORKFLOWS } from "@/lib/workflows";
import { call } from "@/test/call";
import { createProject, signUp } from "@/test/helpers";

import { deleteGroup } from "./groups";
import { createWorkflow, deleteWorkflow, getWorkflow, listWorkflows, moveWorkflow, updateWorkflow } from "./workflows";

/** The inbox's workflows over the API (docs/plan.md, Inbox automation, W8): each trigger's ordered list. */

async function setup() {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const admin = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  await prisma.readerGroup.create({ data: { projectId: project.id, key: "vip", name: "VIP", conditions: [{ property: "plan", op: "is", value: "vip" }] } });
  return {
    projectId: project.id,
    admin,
    add: (name: string, trigger: "conversation_started" | "user_replied" = "conversation_started") => call(createWorkflow, admin, { name, trigger, actions: [{ kind: "mark_priority" }] }),
    /** Each list as it runs: "trigger: name, name". */
    lists: async () => {
      const { workflows } = await call(listWorkflows, admin, {});
      // Places are 0, 1, … in each list as it's stored, with no gaps.
      for (const trigger of ["conversation_started", "user_replied"]) {
        const places = (await prisma.workflow.findMany({ where: { projectId: project.id, trigger }, orderBy: { position: "asc" }, select: { position: true } })).map((w) => w.position);
        expect(places).toEqual(places.map((_, at) => at));
      }
      return workflows.map((w) => `${w.trigger}: ${w.name}${w.enabled ? "" : " (off)"}`);
    },
  };
}

test("a workflow goes last in its trigger's list, on and for everyone unless said, and moves within it", async () => {
  const { admin, add, lists } = await setup();
  const a = await add("A");
  const b = await add("B");
  const c = await add("C");
  const replies = await add("Replies", "user_replied");
  expect(a).toMatchObject({ name: "A", trigger: "conversation_started", position: 0, enabled: true, conditions: [], actions: [{ kind: "mark_priority" }] });
  expect(await call(getWorkflow, admin, { id: replies.id })).toMatchObject({ name: "Replies", position: 0 });
  // The triggers in the path's order, each list top to bottom.
  expect(await lists()).toEqual(["conversation_started: A", "conversation_started: B", "conversation_started: C", "user_replied: Replies"]);

  expect(await call(moveWorkflow, admin, { id: c.id, position: 0 })).toMatchObject({ position: 0 });
  expect(await lists()).toEqual(["conversation_started: C", "conversation_started: A", "conversation_started: B", "user_replied: Replies"]);
  // Left out, or past the end: last.
  expect(await call(moveWorkflow, admin, { id: c.id })).toMatchObject({ position: 2 });
  expect(await call(moveWorkflow, admin, { id: a.id, position: 99 })).toMatchObject({ position: 2 });
  expect(await lists()).toEqual(["conversation_started: B", "conversation_started: C", "conversation_started: A", "user_replied: Replies"]);

  // Given another trigger it goes last there, and the list it left closes up; the rest of it stays.
  expect(await call(updateWorkflow, admin, { id: b.id, trigger: "user_replied", enabled: false })).toMatchObject({ name: "B", position: 1, enabled: false });
  expect(await lists()).toEqual(["conversation_started: C", "conversation_started: A", "user_replied: Replies", "user_replied: B (off)"]);
  expect(await call(updateWorkflow, admin, { id: a.id, name: "Renamed" })).toMatchObject({ name: "Renamed", position: 1, enabled: true });

  // Deleted, its list closes up.
  expect(await call(deleteWorkflow, admin, { id: c.id })).toEqual({ deleted: c.id });
  expect(await lists()).toEqual(["conversation_started: Renamed", "user_replied: Replies", "user_replied: B (off)"]);
  await expect(call(getWorkflow, admin, { id: c.id })).rejects.toMatchObject({ status: 404 });
});

test("another project's workflow isn't there: not read, changed, moved or deleted", async () => {
  const { add } = await setup();
  const theirs = await add("Theirs");
  const { admin, lists } = await setup();
  for (const attempt of [
    () => call(getWorkflow, admin, { id: theirs.id }),
    () => call(updateWorkflow, admin, { id: theirs.id, name: "Mine now" }),
    () => call(moveWorkflow, admin, { id: theirs.id, position: 0 }),
    () => call(deleteWorkflow, admin, { id: theirs.id }),
  ]) {
    await expect(attempt()).rejects.toMatchObject({ status: 404, code: "not_found" });
  }
  expect(await lists()).toEqual([]);
  expect(await prisma.workflow.findUniqueOrThrow({ where: { id: theirs.id } })).toMatchObject({ name: "Theirs", position: 0 });
});

test("a workflow is for a group the project has, which can't be deleted while a workflow is for it", async () => {
  const { admin, add } = await setup();
  const everyone = await add("Everyone");
  const input = { name: "VIPs first", trigger: "conversation_started" as const, actions: [{ kind: "mark_priority" as const }] };
  await expect(call(createWorkflow, admin, { ...input, conditions: [{ kind: "in_group", group: "nobody" }] })).rejects.toMatchObject({
    status: 400,
    message: "There's no group “nobody”: add it in Settings → User data first",
  });
  await expect(call(updateWorkflow, admin, { id: everyone.id, conditions: [{ kind: "in_group", group: "nobody" }] })).rejects.toMatchObject({ status: 400 });
  // Every group of several conditions.
  await expect(call(createWorkflow, admin, { ...input, conditions: [{ kind: "in_group", group: "vip" }, { kind: "in_group", group: "nobody" }] })).rejects.toMatchObject({ status: 400 });
  // Pattern conditions, the dearest to match, up to the spam filter's cap across the project's workflows; a workflow's own
  // count again when it's changed.
  const pattern = { kind: "match" as const, field: "body" as const, matcher: "pattern" as const, value: "*refund*" };
  const tens = [];
  for (let i = 0; i < 10; i++) {
    tens.push(await call(createWorkflow, admin, { ...input, name: `Patterns ${i}`, conditions: Array.from({ length: 10 }, () => pattern) }));
  }
  await expect(call(createWorkflow, admin, { ...input, conditions: [pattern] })).rejects.toMatchObject({ status: 409, message: "Workflows hold up to 100 pattern conditions: remove some first" });
  await call(updateWorkflow, admin, { id: tens[0]!.id, conditions: Array.from({ length: 10 }, () => pattern) });
  await call(deleteWorkflow, admin, { id: tens[0]!.id });
  await call(createWorkflow, admin, { ...input, conditions: [pattern] });
  // At least one action, of a kind there is.
  await expect(call(createWorkflow, admin, { ...input, actions: [] })).rejects.toMatchObject({ status: 400, message: "A workflow needs an action" });
  await expect(call(createWorkflow, admin, { ...input, actions: [{ kind: "close" } as never] })).rejects.toMatchObject({ status: 400 });

  // Beside a match condition, kept as a block rule keeps its value.
  const vips = await call(createWorkflow, admin, { ...input, conditions: [{ kind: "match", field: "sender_domain", matcher: "is", value: "@ACME.example" }, { kind: "in_group", group: "vip" }] });
  expect(vips.conditions).toEqual([{ kind: "match", field: "sender_domain", matcher: "is", value: "acme.example" }, { kind: "in_group", group: "vip" }]);
  await expect(call(deleteGroup, admin, { group: "vip" })).rejects.toMatchObject({ status: 409, message: "Used by VIPs first; remove it from them first" });
  // For everyone since: the group can go.
  await call(updateWorkflow, admin, { id: vips.id, conditions: [] });
  expect(await call(deleteGroup, admin, { group: "vip" })).toEqual({ deleted: "vip" });
});

test("a workflow whose group is gone can still be renamed, turned off and moved to another trigger: only what changes is checked", async () => {
  const { projectId, admin } = await setup();
  const vips = await call(createWorkflow, admin, { name: "VIPs first", trigger: "conversation_started", conditions: [{ kind: "in_group", group: "vip" }], actions: [{ kind: "mark_priority" }] });
  // Deleted as the release before would, while a deploy overlaps the two: it doesn't know of workflows.
  await prisma.readerGroup.delete({ where: { projectId_key: { projectId, key: "vip" } } });
  expect(await call(updateWorkflow, admin, { id: vips.id, name: "VIPs", enabled: false, trigger: "user_replied" })).toMatchObject({
    name: "VIPs",
    enabled: false,
    trigger: "user_replied",
    conditions: [{ kind: "in_group", group: "vip" }],
  });
  // Given its conditions again, they're checked.
  await expect(call(updateWorkflow, admin, { id: vips.id, conditions: [{ kind: "in_group", group: "vip" }] })).rejects.toMatchObject({ status: 400 });
});

test("a trigger's list holds so many workflows, by creating or by changing a workflow's trigger", async () => {
  const { projectId, admin, add } = await setup();
  await prisma.workflow.createMany({
    data: Array.from({ length: MAX_WORKFLOWS }, (_, position) => ({ projectId, name: `Workflow ${position}`, trigger: "conversation_started", position, actions: [{ kind: "mark_priority" }] })),
  });
  await expect(add("One more")).rejects.toMatchObject({ status: 409, message: `“A conversation starts” has ${MAX_WORKFLOWS} workflows already: delete one first` });
  const reply = await add("A reply's", "user_replied");
  await expect(call(updateWorkflow, admin, { id: reply.id, trigger: "conversation_started" })).rejects.toMatchObject({ status: 409 });
  expect(await prisma.workflow.findUniqueOrThrow({ where: { id: reply.id } })).toMatchObject({ trigger: "user_replied", position: 0 });
});

test("a workflow this release can't read isn't there for its API, and keeps its place in its list", async () => {
  const { projectId, admin, add, lists } = await setup();
  const a = await add("A");
  // As a later release would store them, while a deploy overlaps the two: an action, and a trigger, from after this one.
  const later = await prisma.workflow.create({
    data: { projectId, name: "Later's", trigger: "conversation_started", position: 1, actions: [{ kind: "mark_priority" }, { kind: "close" }] },
  });
  const handover = await prisma.workflow.create({ data: { projectId, name: "Handover's", trigger: "handover", position: 0, actions: [{ kind: "keep" }] } });
  const b = await add("B");
  expect(b.position).toBe(2);
  expect((await call(listWorkflows, admin, {})).workflows.map((w) => `${w.name} ${w.position}`)).toEqual(["A 0", "B 2"]);

  // Not read, changed (turned off or renamed, which would otherwise look harmless), moved or deleted here.
  for (const id of [later.id, handover.id]) {
    for (const attempt of [
      () => call(getWorkflow, admin, { id }),
      () => call(updateWorkflow, admin, { id, enabled: false }),
      () => call(moveWorkflow, admin, { id, position: 0 }),
      () => call(deleteWorkflow, admin, { id }),
    ]) {
      await expect(attempt()).rejects.toMatchObject({ status: 404, code: "not_found" });
    }
  }
  // Moving and deleting the others keeps it in its list, in order.
  await call(moveWorkflow, admin, { id: b.id, position: 0 });
  await call(deleteWorkflow, admin, { id: a.id });
  expect(await prisma.workflow.findMany({ where: { projectId }, orderBy: [{ trigger: "asc" }, { position: "asc" }], select: { name: true, position: true, enabled: true } })).toEqual([
    { name: "B", position: 0, enabled: true },
    { name: "Later's", position: 1, enabled: true },
    { name: "Handover's", position: 0, enabled: true },
  ]);
  expect(await lists()).toEqual(["conversation_started: B"]);
});

test("a set reply given without `translate` (an editor from before, still open; the API) is stored and read as off", async () => {
  const { admin } = await setup();
  const reply = (text: string, translate?: boolean) => ({ kind: "reply_text" as const, text, ...(translate !== undefined && { translate }) });
  const hold = await call(createWorkflow, admin, { name: "Hold", trigger: "about_to_hand_over", actions: [reply("Hi")] });
  expect(hold.actions).toEqual([reply("Hi", false)]);
  expect((await call(updateWorkflow, admin, { id: hold.id, actions: [reply("Hello", true)] })).actions).toEqual([reply("Hello", true)]);
  // Stored without it: read as off.
  await prisma.workflow.update({ where: { id: hold.id }, data: { actions: [reply("Hi")] } });
  expect((await call(getWorkflow, admin, { id: hold.id })).actions).toEqual([reply("Hi", false)]);
  expect((await call(listWorkflows, admin, {})).workflows.find((w) => w.id === hold.id)!.actions).toEqual([reply("Hi", false)]);
});

test("signed-out visitors can be included only in a workflow whose actions give them nothing, whatever the change", async () => {
  const { admin } = await setup();
  const vip = [{ kind: "in_group" as const, group: "vip" }];
  const refusal = { status: 400, message: "Signed-out visitors can't be included in a workflow that does Mark priority: anyone can type a member's address" };
  await expect(call(createWorkflow, admin, { name: "VIPs first", trigger: "conversation_started", conditions: vip, actions: [{ kind: "mark_priority" }], signedOut: true })).rejects.toMatchObject(refusal);
  const kept = await call(createWorkflow, admin, { name: "VIPs self-serve", trigger: "about_to_hand_over", conditions: vip, actions: [{ kind: "dont_hand_over" }], signedOut: true });
  expect(kept.signedOut).toBe(true);
  // Moved to a trigger whose actions give something: refused while it includes them; not once it doesn't.
  const move = { id: kept.id, trigger: "conversation_started" as const, actions: [{ kind: "mark_priority" as const }] };
  await expect(call(updateWorkflow, admin, move)).rejects.toMatchObject(refusal);
  expect(await call(updateWorkflow, admin, { ...move, signedOut: false })).toMatchObject({ trigger: "conversation_started", signedOut: false });
  await expect(call(updateWorkflow, admin, { id: kept.id, signedOut: true })).rejects.toMatchObject(refusal);

  // A row still saying so for actions that don't allow it (the release before, which doesn't know it, changed them):
  // moved back to actions that do, it doesn't include them again unasked.
  await prisma.workflow.update({ where: { id: kept.id }, data: { signedOut: true } });
  expect(await call(getWorkflow, admin, { id: kept.id })).toMatchObject({ signedOut: false });
  expect(await call(updateWorkflow, admin, { id: kept.id, trigger: "about_to_hand_over", actions: [{ kind: "dont_hand_over" }] })).toMatchObject({ signedOut: false });
});
