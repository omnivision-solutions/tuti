import { permanentRedirect } from "next/navigation";

/** "Value of a post" (the old Who's asking page) is on Settings → Feedback, with the way to its boards. */
export default async function Moved(props: PageProps<"/app/[project]/settings/asking">) {
  permanentRedirect(`/app/${(await props.params).project}/settings/feedback`);
}
