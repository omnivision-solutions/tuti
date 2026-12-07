import { settingsMoved } from "@/lib/settings-moved";

/** AI replies (where it answers first, drafts' instructions) is part of Settings → Tuti AI → Answers (docs/plan.md, ST25). */
export default function Moved(props: PageProps<"/app/[project]/settings/inbox-ai">) {
  return settingsMoved(props, "answers", "where");
}
