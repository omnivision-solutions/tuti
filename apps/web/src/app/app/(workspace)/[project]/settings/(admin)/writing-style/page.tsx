import { settingsMoved } from "@/lib/settings-moved";

/** Moved to Settings → Changelog, its Drafting with AI card. */
export default async function Moved(props: PageProps<"/app/[project]/settings/writing-style">) {
  return settingsMoved(props, "changelog", "drafting");
}
