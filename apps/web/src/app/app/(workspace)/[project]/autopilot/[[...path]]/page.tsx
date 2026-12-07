import { pageMoved } from "@/lib/settings-moved";

/** Autopilot is Code changes now: every old address (a link in an email sent before, a bookmark) opens its new one. */
export default async function Moved(props: PageProps<"/app/[project]/autopilot/[[...path]]">) {
  const { path = [] } = await props.params;
  return pageMoved(props, ["code-changes", ...path.map(encodeURIComponent)].join("/"));
}
