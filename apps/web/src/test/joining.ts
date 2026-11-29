import { redirect } from "next/navigation";

import { callerNow } from "./helpers";
import { said } from "./team";

/**
 * Joining a team (invitations.accept, .acceptMine, .decline) through tRPC, as the person acting (actAs): accepted, it
 * goes to the project, as the page does (a redirect, for redirectTarget); refused, `{ error }` with why.
 */
async function joined(answer: Promise<{ project: string }>) {
  const result = await said(answer);
  if (result.project) {
    redirect(`/app/${result.project}`);
  }
  return { error: result.error };
}

export const acceptInvitation = async (token: string) => joined((await callerNow()).invitations.accept({ token }));
export const acceptInvitationById = async (id: string) => joined((await callerNow()).invitations.acceptMine({ id }));
export const declineInvitation = async (id: string) => said((await callerNow()).invitations.decline({ id }));
