import { redirect } from "next/navigation";

import { cookieCaller, serverCaller, unlessRefused } from "@/server/trpc/server";

/** The reference its Endpoints and Settings show, as the team sees it (apiReferences.get), and the portal's address. */
export async function loadReference(slug: string, referenceSlug: string) {
  // The team's (others get a 404, someone signed out the sign-in page).
  const { portalUrl: portal } = await (await serverCaller()).project.get({ project: slug });
  const reference = await unlessRefused((await cookieCaller()).apiReferences.get({ project: slug, slug: referenceSlug }));
  if (!reference) {
    // Deleted (here too, under More), or its address changed: the docs.
    redirect(`/app/${slug}/help-center`);
  }
  return { reference, portal };
}

/** The project's GitHub repositories (githubRepositories.list): where a GitHub reference's Source can move it. */
export async function loadRepositories(slug: string) {
  return (await (await serverCaller()).githubRepositories.list({ project: slug })).repositories;
}
