import { settingsMoved } from "@/lib/settings-moved";

/** Settings → AI models is gone: the AI level, for everything Tuti AI does, is on Tuti AI › General. */
export default async function Moved(props: PageProps<"/app/[project]/settings/ai-models">) {
  return settingsMoved(props, "tuti-ai", "level");
}
