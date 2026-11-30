import { prisma } from "@tuti/db";
import { TRPCError } from "@trpc/server";
import type { z } from "zod";

import { type Actor, type Operation, OperationError } from "@/server/operations/define";
// The router, with every operation, loaded with the test file (as a file's own operation imports were), not inside its
// first test's time.
import "@/server/trpc/server";

import { callerAs } from "./helpers";

/** The router's own refusals, as an operation's (status and code) were before the router checked them first. */
const REFUSALS: Record<string, [401 | 403 | 400, string]> = {
  NOT_FOUND: [403, "forbidden"],
  // The router's FORBIDDEN is only for who may never call it: a key, or a session not the app's, on the account's own
  // operations or signing in (as authorize refuses them, people_only).
  FORBIDDEN: [403, "people_only"],
  UNAUTHORIZED: [401, "unauthorized"],
  BAD_REQUEST: [400, "invalid_input"],
};

/**
 * An operation through the router (callerAs), by its name, as `context`'s actor in its project (none for the account's
 * own): its result, or its refusal as an OperationError, the operation's own (status, code and message as it threw it),
 * or the router's (who may, before the operation runs: its message, with the status and code the operation gave).
 */
export async function call<I extends z.ZodType, O>(operation: Operation<I, O>, { actor, projectId }: { actor: Actor; projectId: string }, input: z.input<I>): Promise<O> {
  const caller = (await callerAs(actor)) as unknown as Record<string, Record<string, (input: unknown) => Promise<O>>>;
  const project = operation.access === "account" ? undefined : (await prisma.project.findUnique({ where: { id: projectId }, select: { slug: true } }))?.slug;
  const [group, name] = operation.name.split(".") as [string, string];
  try {
    // Through `.call`: the caller reads a procedure called `apply` or `call` (codeChangeActions.apply) as the function's own.
    return await caller[group]![name]!.call(undefined, { ...(input as object), ...(project !== undefined && { project }) });
  } catch (error) {
    if (!(error instanceof TRPCError)) {
      throw error;
    }
    // The operation's own refusal, or what failed in it (a database error), as it threw it.
    if (error.cause) {
      throw error.cause;
    }
    const refusal = REFUSALS[error.code];
    if (!refusal) {
      throw error;
    }
    throw new OperationError(refusal[0], refusal[1], error.message);
  }
}
