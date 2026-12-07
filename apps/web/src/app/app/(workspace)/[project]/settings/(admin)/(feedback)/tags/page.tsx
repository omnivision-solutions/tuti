import { settingsMoved } from "@/lib/settings-moved";

/** Settings → Tags is a card on Boards & tags now. */
export default function Moved(props: PageProps<"/app/[project]/settings/tags">) {
  return settingsMoved(props, "boards-tags", "tags");
}
