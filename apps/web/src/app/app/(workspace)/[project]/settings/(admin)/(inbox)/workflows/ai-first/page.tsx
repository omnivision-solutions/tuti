import { permanentRedirect } from "next/navigation";

/** "AI answers first" is where Tuti AI answers, on Settings → Tuti AI → Answers (docs/plan.md, ST25). */
export default async function Moved(props: PageProps<"/app/[project]/settings/workflows/ai-first">) {
  permanentRedirect(`/app/${(await props.params).project}/settings/answers#where`);
}
