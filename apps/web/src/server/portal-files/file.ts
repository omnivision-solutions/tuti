/**
 * A file of the portal's (robots.txt, the changelog's feed, the sitemap, the files for AI tools, a page's Markdown): what
 * it says, and the headers it's served with; a redirect (308, to `headers.location`) says nothing.
 */
export type PortalFile = { body: string; headers: Record<string, string>; status?: 308 };
