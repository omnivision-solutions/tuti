"use client";

import { useState } from "react";

import { CopyButton } from "@/components/copy-button";
import { SettingBlock, SettingRow, SettingsCard } from "@/components/settings-card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const KEY = "YOUR_API_KEY";

/**
 * How each AI tool connects to the MCP server at `url` with a project API key in its Authorization header (the server
 * takes no OAuth, so tools that only connect that way, as claude.ai's and ChatGPT's own connectors, aren't listed; Codex is
 * ChatGPT's): where it goes, and what to paste there.
 */
function aiToolSetups(url: string) {
  return [
    // One line: a backslash-continued command breaks in Windows terminals.
    { tool: "Claude Code", where: "Run in a terminal:", copy: "command", text: `claude mcp add --transport http tuti ${url} --header "Authorization: Bearer ${KEY}"` },
    { tool: "Codex", where: "Add to ~/.codex/config.toml:", copy: "config", text: `[mcp_servers.tuti]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${KEY}" }` },
    {
      tool: "Cursor",
      where: "Add to ~/.cursor/mcp.json:",
      copy: "config",
      text: JSON.stringify({ mcpServers: { tuti: { url, headers: { Authorization: `Bearer ${KEY}` } } } }, null, 2),
    },
  ] as const;
}

/** MCP & API's "Connect an AI tool": the server's address, and a tab per tool with what to paste where. */
export function ConnectAiTool({ url }: { url: string }) {
  const setups = aiToolSetups(url);
  const [tab, setTab] = useState<string>(setups[0].tool);
  const current = setups.find((setup) => setup.tool === tab) ?? setups[0];
  return (
    <SettingsCard id="connect-ai" title="Connect an AI tool">
      <SettingRow label="Server address">
        <div className="flex min-w-0 items-center gap-1 @min-[34rem]/settings:max-w-96">
          <code className="min-w-0 flex-1 font-mono text-xs break-all text-muted-foreground">{url}</code>
          <CopyButton value={url} label="server address" />
        </div>
      </SettingRow>
      <SettingBlock>
        <Tabs value={tab} onValueChange={(value) => setTab(String(value))} className="gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <TabsList aria-label="AI tool">
              {setups.map(({ tool }) => (
                <TabsTrigger key={tool} value={tool}>
                  {tool}
                </TabsTrigger>
              ))}
            </TabsList>
            <CopyButton value={current.text} label={current.copy} wide />
          </div>
          {setups.map(({ tool, where, text }) => (
            <TabsContent key={tool} value={tool} className="gap-2">
              <p className="text-sm text-muted-foreground">{where}</p>
              <pre className="rounded-lg bg-muted p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere">{text}</pre>
            </TabsContent>
          ))}
          <p className="text-xs text-muted-foreground">Put an API key from above in place of {KEY}.</p>
        </Tabs>
      </SettingBlock>
    </SettingsCard>
  );
}
