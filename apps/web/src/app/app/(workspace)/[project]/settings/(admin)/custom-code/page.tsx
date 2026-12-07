import { settingsMoved } from "@/lib/settings-moved";

/** Settings → Custom code is a card on Branding now. */
export default function Moved(props: PageProps<"/app/[project]/settings/custom-code">) {
  return settingsMoved(props, "branding", "custom-code");
}
