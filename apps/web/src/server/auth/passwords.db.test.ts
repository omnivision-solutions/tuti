import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { hashPassword } from "better-auth/crypto";
import { afterEach, expect, test, vi } from "vitest";

import { POST as authRoute } from "@/app/api/auth/[...all]/route";
import { appUrl } from "@/lib/hosts";
import { actAs, signUp } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";
import { request } from "@/test/next-headers";
import { emailPasswordReset, setNewPassword } from "@/test/password-resets";

import { passwords } from "./passwords";

// Better Auth's hash, which the test holds to fill the line; everything else is real.
vi.mock("better-auth/crypto", async (original) => {
  const real = await original<typeof import("better-auth/crypto")>();
  return { ...real, hashPassword: vi.fn(real.hashPassword) };
});

const PASSWORD = "correct horse battery staple"; // what signUp() sets

const post = async (path: string, body: object, cookie = "") => {
  const response = await authRoute(
    new Request(`${appUrl().origin}/api/auth${path}`, {
      method: "POST",
      headers: { host: appUrl().host, origin: appUrl().origin, "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, message: ((await response.json()) as { message?: string }).message };
};

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  Object.entries(fields).forEach(([name, value]) => data.set(name, value));
  return data;
};

afterEach(() => {
  request.host = "";
});

test("with 200 passwords waiting, every way to use one answers the same, changes nothing, and works again after", async () => {
  const user = await signUp("Ada");
  actAs(null);
  request.host = appUrl().host;
  await emailPasswordReset(form({ email: user.email }));
  const token = new URL((await mailbox.latestTo(user.email)).text.split(/\s+/).find((word) => word.includes("/reset-password?"))!).searchParams.get("token")!;

  // Two being hashed and 200 waiting.
  let letGo = () => {};
  const held = new Promise<string>((resolve) => {
    letGo = () => resolve("a hash");
  });
  vi.mocked(hashPassword).mockImplementation(() => held);
  const line = Array.from({ length: 202 }, () => passwords.hash("someone else's"));

  const busy = { status: 503, message: "Tuti is busy right now. Try again in a minute." };
  const newcomer = `e2e-${randomUUID()}@example.com`;
  const nobody = `e2e-${randomUUID()}@example.com`;
  // An address with an account and one without: nothing to tell them apart by. (A wrong password: signUp() keeps the right one's check.)
  expect(await post("/sign-in/email", { email: user.email, password: "wrong horse" })).toEqual(busy);
  expect(await post("/sign-in/email", { email: nobody, password: "wrong horse" })).toEqual(busy);
  expect(await post("/sign-up/email", { email: user.email, password: PASSWORD, name: "Ada" })).toEqual(busy);
  expect(await post("/sign-up/email", { email: newcomer, password: PASSWORD, name: "New" })).toEqual(busy);
  expect(await post("/change-password", { currentPassword: PASSWORD, newPassword: "a brand new password" }, user.cookie)).toEqual(busy);
  const reset = form({ token, password: "a brand new password", confirm: "a brand new password" });
  expect(await setNewPassword(reset)).toEqual({ error: busy.message });
  expect(await prisma.user.count({ where: { email: newcomer } })).toBe(0);

  letGo();
  await Promise.all(line);
  vi.mocked(hashPassword).mockRestore();

  expect((await post("/sign-in/email", { email: user.email, password: PASSWORD })).status).toBe(200);
  // The reset link wasn't used up.
  expect(await setNewPassword(reset)).toEqual({ location: "/app/auth/sign-in?reset=done" });
  expect((await post("/sign-in/email", { email: user.email, password: "a brand new password" })).status).toBe(200);
});
