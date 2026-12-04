import { z } from "zod";

/** A guest's email as the server takes it (server/operations/create.ts: guestDetails), checked in the browser by the same rule. */
export const GUEST_EMAIL = z.email().max(320);
