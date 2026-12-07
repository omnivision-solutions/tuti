import { settingsMoved } from "@/lib/settings-moved";

/** Code changes' Advanced tuning: Autopilot's old address. */
export default function Moved(props: PageProps<"/app/[project]/settings/autopilot/tuning">) {
  return settingsMoved(props, "code-changes/tuning");
}
