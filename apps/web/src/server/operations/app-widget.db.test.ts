import { configFile } from "@tuti/testkit";
import { prisma } from "@tuti/db";
import { decodeJwt, jwtVerify } from "jose";
import { afterEach, expect, test, vi } from "vitest";

import { generateSsoSecret } from "@/server/auth/sso";
import { actAs, createProject, signUp, withoutEmail } from "@/test/helpers";

import { appWidgetToken } from "@/test/widget-panel";

afterEach(() => {
  vi.unstubAllEnvs();
});

test("the team app's widget gets a token for the account, signed with its project's SSO secret, once SSO is on there", async () => {
  const project = await createProject(await signUp());
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { widgetProject: project.slug } }));
  const ada = await signUp("Ada", undefined, { verified: false });
  actAs(ada);

  // SSO off: no token, so the widget is signed out.
  expect(await withoutEmail(() => appWidgetToken())).toEqual({});

  const secret = generateSsoSecret();
  await prisma.project.update({ where: { id: project.id }, data: { ssoSecret: secret } });
  const { token } = await withoutEmail(() => appWidgetToken());
  const { payload } = await jwtVerify(token!, new TextEncoder().encode(secret));
  expect(payload).toMatchObject({ sub: ada.id, name: "Ada" });
  // Not verified (on a server without email, where it signs in so): no address for the project's emails.
  expect(payload.email).toBeUndefined();
  expect(payload.exp! - payload.iat!).toBe(300);
  // Each token is used once, so each call makes a new one.
  expect(decodeJwt((await withoutEmail(() => appWidgetToken())).token!).jti).not.toBe(payload.jti);
});

test("no project named: no token", async () => {
  actAs(await signUp());
  expect(await appWidgetToken()).toEqual({});
});
