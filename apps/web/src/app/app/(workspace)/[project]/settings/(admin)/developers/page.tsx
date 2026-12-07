import { settingsMoved } from "@/lib/settings-moved";

/** Settings → API keys and webhooks is Connections → MCP & API now. */
export default function Moved(props: PageProps<"/app/[project]/settings/developers">) {
  return settingsMoved(props, "mcp-api");
}
