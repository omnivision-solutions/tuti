import { TRPCError } from "@trpc/server";

import { callerNow } from "./helpers";

/**
 * Settings → Team & roles' saves (team.*, invitations.*), through tRPC as the page makes them, as the person acting
 * (actAs): what they answer, or `{ error }` with the refusal's message. Anything else (the database down) is thrown.
 */
export const said = <T,>(answer: Promise<T>): Promise<Partial<T> & { error?: string }> =>
  answer.then(
    (result) => result as Partial<T> & { error?: string },
    (error: unknown) => {
      if (error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR") {
        return { error: error.message } as Partial<T> & { error?: string };
      }
      throw error;
    },
  );

export const changeTeamRole = async (project: string, memberId: string, role: string) =>
  said((await callerNow()).team.changeRole({ project, memberId, role: role as "OWNER" | "ADMIN" | "MEMBER" }));
export const removeMember = async (project: string, memberId: string) => said((await callerNow()).team.remove({ project, memberId }));
export const leaveProject = async (project: string) => said((await callerNow()).team.leave({ project }));
export const createInvitation = async (project: string, email: string, role: string) =>
  said((await callerNow()).invitations.create({ project, email, role: role as "OWNER" | "ADMIN" | "MEMBER" }));
export const sendInvitation = async (project: string, id: string) => said((await callerNow()).invitations.send({ project, id }));
export const sendAllInvitations = async (project: string) => said((await callerNow()).invitations.sendAll({ project }));
export const revokeInvitation = async (project: string, id: string) => said((await callerNow()).invitations.revoke({ project, id }));
