import { settingsMoved } from "@/lib/settings-moved";

/** AI answers (how it writes, its sources, votes from chat) is part of Settings → Tuti AI → Answers (docs/plan.md, ST25). */
export default function Moved(props: PageProps<"/app/[project]/settings/ai-answers">) {
  return settingsMoved(props, "answers", "writing");
}
