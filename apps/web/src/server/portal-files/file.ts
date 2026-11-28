/** A file of the portal's (robots.txt, the changelog's feed, the sitemap): what it says, and the headers it's served with. */
export type PortalFile = { body: string; headers: Record<string, string> };
