import { prisma } from "@tuti/db";
import { headers } from "next/headers";
import { z } from "zod";

import { safeRedirectPath } from "@/lib/redirects";

import { HANDOFF_TTL_SECONDS, hashSecret, isSecret, randomSecret } from "../auth/portal-handoff";
import { portalAddress } from "../custom-domains";
import { sessionFrom } from "../session";
import { type Actor, defineOperation, OperationError } from "./define";

/**
 * Internal: "Continue as <name>" on the app's /app/auth/continue (`access: "account"`, someone signed in to the app):
 * a one-time code for the account, and where to send the browser with it: the portal that asked, at its own address
 * (server/auth/portal-handoff.ts). The portal's state proves it asked; the code is good for a minute, once.
 */
export const continueToPortal = defineOperation({
  name: "portalHandoff.continue",
  title: "Continue to a portal",
  summary: "A one-time code for the signed-in account, and the portal's address to take it to.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "account",
  errors: [404],
  input: z.object({
    // The portal's slug (`project` is the router's own field).
    portal: z.string().max(100),
    state: z.string().max(256),
    redirect: z.string().max(2048),
  }),
  output: z.object({ location: z.string() }),
  run: async ({ actor }, { portal, state, redirect }) => {
    const userId = (actor as Extract<Actor, { kind: "user" }>).userId;
    if (!isSecret(state)) {
      throw new OperationError(400, "invalid_input", "This sign-in link isn't valid. Go back to the portal and try again.", "state");
    }
    const project = await prisma.project.findUnique({ where: { slug: portal }, select: { id: true, slug: true } });
    if (!project) {
      throw new OperationError(404, "not_found", "Project not found.");
    }
    const code = randomSecret();
    // Whether this browser itself started its app session (auth.ts: startedHere): the portal's session is as it was, so
    // someone else's sign-in link opened here can't hand this browser's guest over on the portal.
    const session = await sessionFrom(await headers(), { refresh: false });
    const startedHere = session?.user.id === userId && (session.session as { startedHere?: boolean | null }).startedHere === true;
    await prisma.portalHandoff.create({
      data: {
        codeHash: hashSecret(code),
        projectId: project.id,
        userId,
        stateHash: hashSecret(state),
        expiresAt: new Date(Date.now() + HANDOFF_TTL_SECONDS * 1000),
        startedHere,
      },
    });
    // After the address: it can have a path (a portal under its site's /portal).
    const callback = new URL(`${await portalAddress(project.slug)}/api/auth/continue/callback`);
    callback.searchParams.set("code", code);
    callback.searchParams.set("redirect", safeRedirectPath(redirect, "/"));
    return { location: callback.toString() };
  },
});
