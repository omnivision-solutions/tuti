import { prisma } from "@tuti/db";
import { expect, test } from "vitest";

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
