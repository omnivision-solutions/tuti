import { callerNow } from "./helpers";
import { said } from "./team";

/**
 * Plan licenses (planLicenses.assign, account.unassignLicense, account.claimLicense) through tRPC, as the person acting
 * (actAs): `{}`, or `{ error }`.
 */
export async function assignPlanLicense(project: string, licenseId: string) {
  return said((await callerNow()).planLicenses.assign({ project, licenseId }));
}

export async function unassignPlanLicense(licenseId: string) {
  return said((await callerNow()).account.unassignLicense({ licenseId }));
}

export async function claimPlanLicense(claim: string) {
  return said((await callerNow()).account.claimLicense({ claim }));
}
