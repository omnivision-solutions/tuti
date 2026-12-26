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
        "Keeps help center articles' finished pages in the web app's memory, this many megabytes of them, and sends them again to readers who aren't signed in while nothing on the page has changed, which the database is asked on every request. 0: off, every page is made anew. Read when the server starts",
      )
      .default(0),
  })
  .prefault({});
