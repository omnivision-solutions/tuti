import type { Metadata } from "next";

import { TagSettings } from "@/components/tag-settings";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Tags · Settings" };

/** Settings → Feedback and changelog → Tags: the tags the team sorts posts by (owners and admins, as the (admin) layout says). */
export default async function TagsSettingsPage(props: PageProps<"/app/[project]/settings/tags">) {
  const { project: slug } = await props.params;
  const { tags } = await (await serverCaller()).tags.list({ project: slug });
  return <TagSettings projectSlug={slug} tags={tags} />;
}
