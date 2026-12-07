import { permanentRedirect } from "next/navigation";

/** Moved to Settings: how the AI answers is in Tuti AI → Answers. */
export default async function Moved(props: PageProps<"/app/[project]/customize/ai-answers">) {
  permanentRedirect(`/app/${(await props.params).project}/settings/answers#writing`);
}
