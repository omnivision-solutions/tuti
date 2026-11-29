import { redirect } from "next/navigation";

import { callerNow } from "./helpers";
import { said } from "./team";

/**
 * Plan licenses (planLicenses.assign, account.unassignLicense, account.claimLicense) through tRPC, as the person acting
 * (actAs): `{}`, or `{ error }`. Claimed, it goes to Licenses, as the redeem page does (a redirect, for redirectTarget).
 */
export async function assignPlanLicense(project: string, licenseId: string) {
  return said((await callerNow()).planLicenses.assign({ project, licenseId }));
}

export async function unassignPlanLicense(licenseId: string) {
  return said((await callerNow()).account.unassignLicense({ licenseId }));
}

export async function claimPlanLicense(claim: string) {
  const result = await said((await callerNow()).account.claimLicense({ claim }));
  if (result.error === undefined) {
    redirect("/app/licenses");
  }
  return result;
}
