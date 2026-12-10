"use client";

import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { useCustomizeForm } from "@/components/customize-shell";
import { SettingRow, SettingsCard } from "@/components/settings-card";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import type { AiFirstSettings as Settings } from "@/server/operations/ai-first";

/** After how many days with no reply a conversation the AI answered closes, as the form sends it. */
const CLOSE_OPTIONS = [
  { value: "1", label: "1 day" },
  { value: "3", label: "3 days" },
  { value: "7", label: "7 days" },
  { value: "never", label: "Never" },
] as const;

/** What keeps the AI from answering, in words. */
export const OFF_FOR: Record<Settings["offFor"][number], string> = {
  no_ai_answers: "This server has no AI answers",
  no_articles: "No published articles",
  out_of_credits: "Out of credits",
};

/**
 * Settings → Tuti AI → Answers' Where it answers (docs/plan.md, Inbox automation, W14; ST25): what keeps it off right now,
 * then its switches for answering first in the widget and by email, the name its emails come from, and after how long
 * with no reply a conversation it answered closes, saved with the page's "Save changes". Its replies follow How it writes,
 * on the same page.
 */
export function AiFirstSettings({ projectSlug, projectName, settings, maxName }: { projectSlug: string; projectName: string; settings: Settings; maxName: number }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const { state, pending, form } = useCustomizeForm({
    save: async (_prev, formData) => {
      try {
        const close = formData.get("closeAfterDays");
        await trpc.aiFirst.update.mutate({
          project: projectSlug,
          widget: formData.get("widget") === "on",
          email: formData.get("email") === "on",
          name: String(formData.get("name") ?? ""),
          closeAfterDays: close === "never" ? null : (Number(close) as 1 | 3 | 7),
        });
      } catch (error) {
        // In a toast too, as the drafts' form does: saved with it, this card may be off the screen.
        const said = errorMessage(error);
        toast.error(said);
        return { error: said };
      }
      toast.success("Where it answers saved");
      router.refresh();
      return {};
    },
  });
  return (
    <form {...form} inert={pending} className="flex flex-col gap-2">
      {/* Workflows' step "Tuti AI answers first" opens it here. */}
      <SettingsCard
        id="where"
        title="Where it answers"
        description={settings.offFor.length > 0 ? <span role="status">Off for now: {settings.offFor.map((reason) => OFF_FOR[reason]).join(" · ")}</span> : "Before your team, in new conversations."}
      >
        <SettingRow label="Widget" htmlFor="ai-first-widget" inline>
          <Switch id="ai-first-widget" name="widget" defaultChecked={settings.widget} />
        </SettingRow>
        <SettingRow label="Email" htmlFor="ai-first-email" inline>
          <Switch id="ai-first-email" name="email" defaultChecked={settings.email} />
        </SettingRow>
        <SettingRow label="Name on emails" htmlFor="ai-first-name" inline>
          <Input id="ai-first-name" name="name" defaultValue={settings.name ?? ""} maxLength={maxName} placeholder={projectName} autoComplete="off" className="w-28 @min-[20rem]/settings:w-40" />
        </SettingRow>
        {/* Under its label on phones: four options don't fit beside it. */}
        <SettingRow label={<span id="ai-close-label">Close answered conversations after</span>}>
          <Segmented name="closeAfterDays" options={CLOSE_OPTIONS} defaultValue={settings.closeAfterDays === null ? "never" : `${settings.closeAfterDays}`} aria-labelledby="ai-close-label" />
        </SettingRow>
      </SettingsCard>
      {state.error && <FieldError>{state.error}</FieldError>}
    </form>
  );
}

