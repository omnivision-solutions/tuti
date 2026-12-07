import type { Metadata } from "next";
import { AutopilotTargetPage } from "@/components/autopilot-target-page";

export const metadata: Metadata = { title: "Code changes" };

/** A post's review in Autopilot: its updates from every pull request on it. */
export default async function AutopilotPostPage(props: PageProps<"/app/[project]/code-changes/feedback/[id]">) {
  const [{ project, id }, searchParams] = await Promise.all([props.params, props.searchParams]);
  return <AutopilotTargetPage slug={project} type="feedback" id={id} searchParams={searchParams} />;
}
