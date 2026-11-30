import { prisma } from "@tuti/db";
import { expect, test } from "vitest";

import { getAccount } from "@/server/operations/account";
import { getAiFirst } from "@/server/operations/ai-first";
import type { Actor, OperationError } from "@/server/operations/define";
import { registerDevice } from "@/server/operations/devices";

import { call } from "./call";
import { createProject, signUp } from "./helpers";

/** The tests' `call` (through the router): a user actor's named session reaches the operation, as the mobile app's does. */

test("a user actor's session id reaches the operation: a device registers on that session; a session with no row, or not the app's, is a mistake", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const session = await prisma.session.findFirstOrThrow({ where: { userId: owner.id } });
  const device = { deviceId: "phone-1", token: "ExponentPushToken[phone-1]", platform: "ios" as const };

  await call(registerDevice, { actor: { kind: "user", userId: owner.id, sessionId: session.id }, projectId: project.id }, device);
  expect(await prisma.device.findMany({ where: { userId: owner.id }, select: { deviceId: true, sessionId: true } })).toEqual([{ deviceId: "phone-1", sessionId: session.id }]);

  await expect(call(registerDevice, { actor: { kind: "user", userId: owner.id, sessionId: "no-such-session" }, projectId: project.id }, device)).rejects.toThrow("has no session no-such-session");
  // A portal's session: its token is refused before the router (api-auth.ts), so naming it is a mistake too.
  await prisma.session.update({ where: { id: session.id }, data: { boundTo: project.id } });
  await expect(call(registerDevice, { actor: { kind: "user", userId: owner.id, sessionId: session.id }, projectId: project.id }, device)).rejects.toThrow("isn't the app's");
});

// The router's own refusals (before the operation runs) come back as the operations' were: 403 forbidden off the team
// or for another project's key, 401 unauthorized signed out. Tests moved onto `call` assert those.
test("the router's refusals keep the operation's status and code: off the team, another project's key, signed out, a key on the account's, no such project", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const outsider = await signUp("Outsider");
  const theirs = await createProject(outsider);
  const key = await prisma.apiKey.create({ data: { projectId: theirs.id, name: "Theirs", scope: "WRITE", keyHash: crypto.randomUUID(), prefix: "tuti_t", createdById: outsider.id } });
  const refusal = (actor: Actor) => call(getAiFirst, { actor, projectId: project.id }, {}).then(() => "ran", (error: OperationError) => ({ status: error.status, code: error.code }));

  expect(await refusal({ kind: "user", userId: outsider.id })).toEqual({ status: 403, code: "forbidden" });
  expect(await refusal({ kind: "apiKey", keyId: key.id, projectId: theirs.id, scope: "write", createdById: outsider.id })).toEqual({ status: 403, code: "forbidden" });
  expect(await refusal({ kind: "visitor", visitorHash: null })).toEqual({ status: 401, code: "unauthorized" });
  // A key on the account's own operations (they're a person's): refused as they refused it, 403 people_only. A project that isn't there: 400.
  const ownKey = await prisma.apiKey.create({ data: { projectId: project.id, name: "Ours", scope: "WRITE", keyHash: crypto.randomUUID(), prefix: "tuti_k", createdById: owner.id } });
  const keyActor: Actor = { kind: "apiKey", keyId: ownKey.id, projectId: project.id, scope: "write", createdById: owner.id };
  expect(await call(getAccount, { actor: keyActor, projectId: project.id }, {}).then(() => "ran", (error: OperationError) => ({ status: error.status, code: error.code }))).toEqual({ status: 403, code: "people_only" });
  expect(await call(getAiFirst, { actor: { kind: "user", userId: owner.id }, projectId: "no-such-project" }, {}).then(() => "ran", (error: OperationError) => ({ status: error.status, code: error.code }))).toEqual({ status: 400, code: "invalid_input" });
});
