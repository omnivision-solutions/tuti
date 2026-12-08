import { settingsMoved } from "@/lib/settings-moved";

/** Moved to Settings → Inbox › Spam filter (docs/plan.md, ST17). */
export default async function Moved(props: PageProps<"/app/[project]/settings/workflows/spam">) {
  return settingsMoved(props, "spam");
}
