import { settingsMoved } from "@/lib/settings-moved";

/** "Ask a person" starts a conversation in the inbox, so it's on with the widget's Messages (Settings → Widget's Tabs, docs/plan.md ST14). */
export default async function Moved(props: PageProps<"/app/[project]/settings/ask-a-person">) {
  return settingsMoved(props, "widget", "tabs");
}
