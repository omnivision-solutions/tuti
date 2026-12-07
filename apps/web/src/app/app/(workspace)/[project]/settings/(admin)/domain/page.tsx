import { settingsMoved } from "@/lib/settings-moved";

/** Settings → Domain is Address now. */
export default function Moved(props: PageProps<"/app/[project]/settings/domain">) {
  return settingsMoved(props, "address");
}
