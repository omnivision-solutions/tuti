import { settingsMoved } from "@/lib/settings-moved";

/** Moved to Settings → Workflows, its Spam filter step (docs/plan.md, ST17). */
export default async function Moved(props: PageProps<"/app/[project]/settings/spam">) {
  return settingsMoved(props, "workflows", "spam");
}
