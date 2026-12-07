import { settingsMoved } from "@/lib/settings-moved";

/** Settings → Autopilot is Tuti AI → Code changes now. */
export default function Moved(props: PageProps<"/app/[project]/settings/autopilot">) {
  return settingsMoved(props, "code-changes");
}
