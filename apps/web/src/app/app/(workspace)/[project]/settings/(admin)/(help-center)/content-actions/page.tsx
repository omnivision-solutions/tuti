import { settingsMoved } from "@/lib/settings-moved";

/** Moved to Settings → Help center, its Article page card. */
export default async function Moved(props: PageProps<"/app/[project]/settings/content-actions">) {
  return settingsMoved(props, "help-center", "article-page");
}
