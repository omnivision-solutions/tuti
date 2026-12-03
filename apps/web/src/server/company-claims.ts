import { type CompanyDetails, MAX_COMPANIES_PER_PERSON } from "@tuti/jobs";
import { z } from "zod";

import { MAX_PROPERTY_TEXT, propertyChanges } from "@tuti/shared/user-properties";

/** Companies as SSO tokens and the API give them (operations/companies.ts, auth/sso.ts): what each field may be. */

export const companyExternalId = z.string().trim().min(1).max(255);
export const companyName = z.string().trim().min(1).max(MAX_PROPERTY_TEXT);
export const companyDomain = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/, "A domain, like acme.com");

/**
 * The companies an SSO token names (its `companies` list, else its `company` object), as single sign-on and the widget's
 * `identify` read them: never failing the sign-in, so a company that doesn't read (no name, a bad domain) is left out, as
 * bad properties are, and past the first 20 too. Undefined when the token names none that read: their memberships stay.
 */
export function tokenCompanies(company: unknown, companies: unknown): CompanyDetails[] | undefined {
  const list = Array.isArray(companies) ? companies : typeof company === "object" && company !== null && !Array.isArray(company) ? [company] : undefined;
  if (!list) {
    return undefined;
  }
  const claim = z.object({
    // An app's own ids are often numbers.
    id: z.union([z.string(), z.number().int()]).transform(String).pipe(companyExternalId).optional(),
    name: companyName,
    // null removes it, as companies.upsert's does.
    domain: companyDomain.nullable().optional(),
    // Absent stays absent: a company named alone isn't locked and rewritten on every sign-in.
    properties: z.unknown().optional().transform((value) => (value === undefined ? undefined : propertyChanges(value))),
  });
  const read = list.flatMap((item) => {
    const parsed = claim.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
  // A list of none says they're at none; one where none read says nothing.
  return list.length > 0 && read.length === 0 ? undefined : read.slice(0, MAX_COMPANIES_PER_PERSON);
}
