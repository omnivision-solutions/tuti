import { settingsMoved } from "@/lib/settings-moved";

/** Settings → Groups is a card on User data now. */
export default function Moved(props: PageProps<"/app/[project]/settings/groups">) {
  return settingsMoved(props, "user-data", "groups");
}
