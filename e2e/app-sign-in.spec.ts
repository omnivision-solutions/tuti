import { randomInt } from "node:crypto";

import { expect, test } from "./fixtures";

import { APP_URL } from "./env";
import { signUp } from "./helpers";

// What the real server's routing adds to app-sign-in.db and app-session.db, which call the route handlers directly: the
// proxy in front of both (it sets cookies of its own and drops headers on /api/trpc) passes the app's sign-in and its token.
test("the mobile app signs in with a password and uses the session on the router, through the real server's routing", async ({ browser }) => {
  const olive = await signUp(browser, APP_URL, "Olive Owner");

  // The app posts the address and password, its link scheme where a page's origin would be: no browser, and no cookie back.
  const response = await fetch(`${APP_URL}/api/auth/app/sign-in/email`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "expo-origin": "tuti://",
      "x-forwarded-for": `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`,
    },
    body: JSON.stringify({ email: olive.email, password: "correct horse battery staple" }),
  });
  expect(response.status).toBe(200);
  expect(response.headers.getSetCookie()).toEqual([]);
  const { token } = (await response.json()) as { token: string };

  // Through the router with its Tuti-Client header, as the app asks.
  const projects = await fetch(`${APP_URL}/api/trpc/account.projects?input=${encodeURIComponent(JSON.stringify({ json: {} }))}`, {
    headers: { authorization: `Bearer ${token}`, "tuti-client": "mobile" },
  });
  expect(projects.status).toBe(200);
  expect(((await projects.json()) as { result: { data: { json: unknown } } }).result.data.json).toEqual({ projects: [] });
});
