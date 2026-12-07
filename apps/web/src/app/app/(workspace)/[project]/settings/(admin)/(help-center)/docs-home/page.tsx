import { settingsMoved } from "@/lib/settings-moved";

/** Moved to Settings → Help center, its Home card. */
export default async function Moved(props: PageProps<"/app/[project]/settings/docs-home">) {
  return settingsMoved(props, "help-center", "home");
}
