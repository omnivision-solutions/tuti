import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { DISPOSABLE_REFUSED } from "@tuti/shared/disposable-emails";
import { configFile } from "@tuti/testkit";
import { expect, test, vi } from "vitest";

import { callerAs, signUp } from "@/test/helpers";

import { auth } from "./auth/auth";

const APP_URL = process.env.APP_URL!;

/** Signs up on the app as its form does. */
const signUpOnApp = (email: string) =>
  auth.handler(
    new Request(`${APP_URL}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { host: new URL(APP_URL).host, origin: APP_URL, "content-type": "application/json" },
      body: JSON.stringify({ email, name: "Ada", password: "correct horse battery staple", callbackURL: "/app" }),
    }),
  );

const blocking = () => vi.stubEnv("TUTI_CONFIG", configFile({ disposableEmails: { blockSignUp: true } }));

test("with blockSignUp, signing up with a disposable address is refused, and makes no account; other addresses sign up", async () => {
  const throwaway = `e2e-${randomUUID()}@mailinator.com`;
  expect((await signUpOnApp(`e2e-${randomUUID()}@mailinator.com`)).ok).toBe(true);

  blocking();
  const refused = await signUpOnApp(throwaway);
  expect(refused.status).toBe(400);
  expect(await refused.json()).toMatchObject({ code: "disposable_address", message: DISPOSABLE_REFUSED });
  expect(await prisma.user.count({ where: { email: throwaway } })).toBe(0);
  expect((await signUpOnApp(`e2e-${randomUUID()}@example.com`)).ok).toBe(true);
});

// An account a portal sign-in made never went through the form: its password set later, it could make projects.
test("with blockSignUp, an account with a disposable address can't create a project", async () => {
  blocking();
  const slug = `throwaway-${randomUUID().slice(0, 8)}`;
  const throwaway = await callerAs(await signUp("Throwaway", `e2e-${randomUUID()}@mailinator.com`));
  await expect(throwaway.projects.create({ name: "Throwaway", slug })).rejects.toMatchObject({ code: "CONFLICT", message: DISPOSABLE_REFUSED });
  expect(await prisma.project.count({ where: { slug } })).toBe(0);

  await (await callerAs(await signUp("Owner"))).projects.create({ name: "Real", slug });
});
