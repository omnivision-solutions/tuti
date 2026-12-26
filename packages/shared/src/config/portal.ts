import { z } from "zod";

/** Every project's portal. */
export const portal = z
  .strictObject({
    keptPagesMb: z
      .number()
      .int()
      .min(0)
      .max(4096)
      .describe(
        "The web app's memory for help center articles' finished pages, in megabytes: sent again to readers who aren't signed in while nothing on the page has changed, which the database is asked on every request. 0 turns it off: every page is made anew",
      )
      .default(64),
  })
  .prefault({});
