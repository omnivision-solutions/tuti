import { expect, test } from "vitest";

import { ACTIONS, actionsFor, storedWorkflow, TRIGGER_KEYS, workflowConditions, workflowSummary } from "./workflows";

test("every action says which triggers offer it, and each trigger offers one", () => {
  for (const trigger of TRIGGER_KEYS) {
    expect(actionsFor(trigger).length).toBeGreaterThan(0);
  }
  expect(actionsFor("conversation_started")).toEqual(["mark_priority", "straight_to_person"]);
  expect(actionsFor("user_replied")).toEqual(["mark_priority", "straight_to_person"]);
  // A marking action: the next workflow still runs; Straight to a person ends the list.
  expect(ACTIONS.mark_priority.deciding).toBe(false);
  expect(ACTIONS.straight_to_person.deciding).toBe(true);
});

test("a stored workflow is read whole, or not at all", () => {
  const stored = { trigger: "user_replied", conditions: [{ kind: "in_group", group: "vip" }], actions: [{ kind: "mark_priority" }] };
  expect(storedWorkflow(stored)).toEqual({ conditions: stored.conditions, actions: stored.actions });
  expect(storedWorkflow({ ...stored, conditions: [] })).toEqual({ conditions: [], actions: stored.actions });
  // A trigger, a condition or an action from a later release; no action at all.
  expect(storedWorkflow({ ...stored, trigger: "handover" })).toBeNull();
  expect(storedWorkflow({ ...stored, conditions: [{ kind: "channel", channel: "email" }] })).toBeNull();
  expect(storedWorkflow({ ...stored, actions: [{ kind: "mark_priority" }, { kind: "close" }] })).toBeNull();
  expect(storedWorkflow({ ...stored, actions: [] })).toBeNull();
  expect(storedWorkflow({ ...stored, actions: null })).toBeNull();
});

test("a workflow's one line: who it's for, by the group's name, then what it does", () => {
  expect(workflowSummary({ conditions: [{ kind: "in_group", group: "enterprise" }], actions: [{ kind: "mark_priority" }] }, { enterprise: "Enterprise" })).toBe("In Enterprise: mark priority");
  expect(workflowSummary({ conditions: [], actions: [{ kind: "mark_priority" }] }, {})).toBe("Everyone: mark priority");
  expect(
    workflowSummary(
      { conditions: [{ kind: "match", field: "subject", matcher: "contains", value: "refund" }, { kind: "in_group", group: "enterprise" }], actions: [{ kind: "mark_priority" }] },
      { enterprise: "Enterprise" },
    ),
  ).toBe("Subject contains refund, In Enterprise: mark priority");
});

test("match conditions keep their values as block rules do, and refuse what would match nothing or anything", () => {
  const parse = (value: string, field = "sender_domain", matcher = "is") => workflowConditions.safeParse([{ kind: "match", field, matcher, value }]);
  expect(parse(" @ACME.example ").data).toEqual([{ kind: "match", field: "sender_domain", matcher: "is", value: "acme.example" }]);
  expect(parse("Refund", "subject", "contains").data).toEqual([{ kind: "match", field: "subject", matcher: "contains", value: "Refund" }]);
  expect(parse("@").error?.issues[0]?.message).toBe("Enter a value");
  expect(parse("**", "body", "pattern").error?.issues[0]?.message).toBe("Add something besides * and ?");
  expect(parse("x".repeat(101), "body", "pattern").error?.issues[0]?.message).toBe("Keep a pattern under 100 characters");
  expect(parse("!!", "subject", "contains").error?.issues[0]?.message).toBe("Add a word");
  // "is" on a domain or an address takes only one: anything else could never match.
  for (const notADomain of ["https://acme.example", "1.2.3.4", "-acme.example", "acme-.example", "acme.example-", "acme"]) {
    expect(parse(notADomain).error?.issues[0]?.message, notADomain).toBe("Enter a domain, like acme.example");
  }
  expect(parse("mail.acme-corp.co.uk").success).toBe(true);
  expect(parse("Kim Lee", "sender_address").error?.issues[0]?.message).toBe("Enter an address, like kim@acme.example");
  expect(parse("sales", "sent_to").error?.issues[0]?.message).toBe("Enter an address, like kim@acme.example");
  expect(parse("E2E-Sales@Example.com", "sent_to").data).toEqual([{ kind: "match", field: "sent_to", matcher: "is", value: "e2e-sales@example.com" }]);
  expect(parse("gmail.com").success).toBe(true);
  expect(parse("sales", "sent_to", "starts_with").success).toBe(true);
  // Only the seven text fields; and several conditions, up to ten.
  expect(parse("x", "in_group", "is").success).toBe(false);
  expect(workflowConditions.safeParse(Array.from({ length: 10 }, () => ({ kind: "in_group", group: "vip" }))).success).toBe(true);
  expect(workflowConditions.safeParse(Array.from({ length: 11 }, () => ({ kind: "in_group", group: "vip" }))).success).toBe(false);
});
