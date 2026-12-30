import { z } from "zod";

/**
 * Addresses at a disposable domain (a throwaway inbox anyone can get: mailinator.com and the like), by the list Tuti
 * ships (`@tuti/shared`'s disposable-domains.json, refreshed weekly) and, where on, DeBounce's free check.
 */
export const disposableEmails = z
  .strictObject({
    blockProjects: z
      .boolean()
      .describe("Refuses Create project for an account whose address is at a disposable domain. The account still signs in, reads portals and joins teams it's invited to")
      .default(false),
    debounce: z
      .boolean()
      .describe("Also asks DeBounce's free check (disposable.debounce.io) about a domain the list doesn't have, once a month per domain in each running process (a restart asks again); only the domain is sent. Its answer is ignored when it fails or is slow")
      .default(false),
  })
  .prefault({});
