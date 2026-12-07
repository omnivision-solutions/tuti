import { settingsMoved } from "@/lib/settings-moved";

/** Settings → User properties is a card on User data now. */
export default function Moved(props: PageProps<"/app/[project]/settings/properties">) {
  return settingsMoved(props, "user-data", "properties");
}
