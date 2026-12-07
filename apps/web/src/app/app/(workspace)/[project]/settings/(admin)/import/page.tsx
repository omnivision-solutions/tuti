import { settingsMoved } from "@/lib/settings-moved";

/** Settings → Import is Connections → Import & export now. */
export default function Moved(props: PageProps<"/app/[project]/settings/import">) {
  return settingsMoved(props, "import-export");
}
