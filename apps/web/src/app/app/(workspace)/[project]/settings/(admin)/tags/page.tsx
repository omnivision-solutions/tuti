import type { Metadata } from "next";

import { TagSettings } from "@/components/tag-settings";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Tags · Settings" };

/** Settings → Feedback and changelog → Tags: the tags the team sorts posts by (owners and admins). */
export default async function TagsSettingsPage(props: PageProps<"/app/[project]/settings/tags">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.access): anyone else gets a 404 (tags.list alone is the whole team's).
  const [, { tags }] = await Promise.all([trpc.settings.access({ project: slug }), trpc.tags.list({ project: slug })]);
  return <TagSettings projectSlug={slug} tags={tags} />;
}
