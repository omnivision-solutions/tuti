import { settingsMoved } from "@/lib/settings-moved";

/** Settings → Access is a card on Access & sign-in now. */
export default function Moved(props: PageProps<"/app/[project]/settings/access">) {
  return settingsMoved(props, "access-sign-in", "access");
}
