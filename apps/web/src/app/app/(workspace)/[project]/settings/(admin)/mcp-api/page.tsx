import type { Metadata } from "next";
import { BookOpenIcon } from "lucide-react";

import { ApiKeys, CreateKeyDialog } from "@/components/api-keys";
import { ConnectAiTool } from "@/components/connect-ai-tool";
import { IconTooltip } from "@/components/icon-tooltip";
import { SettingsCard, SettingsPane } from "@/components/settings-card";
import { buttonVariants } from "@/components/ui/button";
import { AddWebhookDialog, Webhooks } from "@/components/webhooks";
import { appUrl } from "@/lib/hosts";
import { TUTI_HELP } from "@/lib/tuti-help";
import { helpInWidget } from "@/lib/app-portal";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "MCP & API · Settings" };

/**
 * Settings → Connections → MCP & API: API keys (REST and MCP), how to connect an AI tool to the MCP server, and webhooks.
 * The keys and webhooks are each a list with its count (once it has any) and its "add" dialog.
 */
export default async function McpApiSettingsPage(props: PageProps<"/app/[project]/settings/mcp-api">) {
  const { project: slug } = await props.params;
  const { keys, webhooks } = await (await serverCaller()).settings.developers({ project: slug });

  return (
    <SettingsPane
      title="MCP & API"
      description="Keys for your code and AI tools, and webhooks for your servers."
      actions={
        <IconTooltip label="API docs">
          {/* In Tuti's own widget where the app has it (as HelpLink), else a new tab. */}
          <a
            href={`${TUTI_HELP}/api-and-mcp`}
            target="_blank"
            rel="noreferrer"
            data-tuti-article={helpInWidget() ? "api-and-mcp" : undefined}
            aria-label={helpInWidget() ? "API docs" : "API docs (opens in a new tab)"}
            className={buttonVariants({ variant: "outline", size: "icon-sm" })}>
            <BookOpenIcon aria-hidden />
          </a>
        </IconTooltip>
      }
    >
      <SettingsCard id="api-keys" title="API keys" count={keys.length || undefined} action={<CreateKeyDialog projectSlug={slug} apiUrl={`${appUrl().origin}/api/v1`} />}>
        <ApiKeys projectSlug={slug} keys={keys} />
      </SettingsCard>

      <ConnectAiTool url={`${appUrl().origin}/api/mcp`} />

      <SettingsCard id="webhooks" title="Webhooks" count={webhooks.length || undefined} action={<AddWebhookDialog projectSlug={slug} />}>
        <Webhooks projectSlug={slug} webhooks={webhooks} />
      </SettingsCard>
    </SettingsPane>
  );
}
