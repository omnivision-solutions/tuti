import type { Metadata } from "next";
import { BookOpenIcon } from "lucide-react";

import { ApiKeys, CreateKeyDialog } from "@/components/api-keys";
import { IconTooltip } from "@/components/icon-tooltip";
import { SettingsCard, SettingsPane } from "@/components/settings-card";
import { buttonVariants } from "@/components/ui/button";
import { AddWebhookDialog, Webhooks } from "@/components/webhooks";
import { appUrl } from "@/lib/hosts";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "API keys and webhooks · Settings" };

/** Settings → API keys and webhooks: API keys (REST and MCP) and webhooks, each a list with its count (once it has any) and its "add" dialog. */
export default async function DevelopersSettingsPage(props: PageProps<"/app/[project]/settings/developers">) {
  const { project: slug } = await props.params;
  const { keys, webhooks } = await (await serverCaller()).settings.developers({ project: slug });

  return (
    <SettingsPane
      title="API keys and webhooks"
      actions={
        <IconTooltip label="API docs">
          <a href="/api/docs" aria-label="API docs" className={buttonVariants({ variant: "outline", size: "icon-sm" })}>
            <BookOpenIcon aria-hidden />
          </a>
        </IconTooltip>
      }
    >
      <SettingsCard title="API keys" count={keys.length || undefined} action={<CreateKeyDialog projectSlug={slug} apiUrl={`${appUrl().origin}/api/v1`} />}>
        <ApiKeys projectSlug={slug} keys={keys} />
      </SettingsCard>

      <SettingsCard title="Webhooks" count={webhooks.length || undefined} action={<AddWebhookDialog projectSlug={slug} />}>
        <Webhooks projectSlug={slug} webhooks={webhooks} />
      </SettingsCard>
    </SettingsPane>
  );
}
