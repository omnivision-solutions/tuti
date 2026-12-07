import { settingsMoved } from "@/lib/settings-moved";

/** "A post's value" (the old Who's asking page) is a card on Settings → Feedback › General. */
export default function Moved(props: PageProps<"/app/[project]/settings/asking">) {
  return settingsMoved(props, "feedback", "value");
}
