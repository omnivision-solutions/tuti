import { settingsMoved } from "@/lib/settings-moved";

/** Settings → Single sign-on is a card on Access & sign-in now. */
export default function Moved(props: PageProps<"/app/[project]/settings/sso">) {
  return settingsMoved(props, "access-sign-in", "sso");
}
