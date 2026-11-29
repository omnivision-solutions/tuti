import { redirect } from "next/navigation";

import { callerNow } from "./helpers";
import { said } from "./team";

/**
 * "Continue as <name>" (portalHandoff.continue) through tRPC, as the person acting (actAs): it goes to the portal's
 * callback as the page does (a redirect, for redirectTarget); refused, `{ error }` with why.
 */
export async function continueToPortal(portal: string, state: string, redirectPath: string) {
  const result = await said((await callerNow()).portalHandoff.continue({ portal, state, redirect: redirectPath }));
  if (result.location) {
    redirect(result.location);
  }
  return { error: result.error };
}
