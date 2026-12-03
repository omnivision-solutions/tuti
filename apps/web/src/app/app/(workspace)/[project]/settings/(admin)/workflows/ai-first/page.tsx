import { permanentRedirect } from "next/navigation";

/** "AI answers first" is how the AI replies in the Inbox, so it's set with the drafts (Settings → AI replies). */
export default async function Moved(props: PageProps<"/app/[project]/settings/workflows/ai-first">) {
  permanentRedirect(`/app/${(await props.params).project}/settings/inbox-ai`);
}
