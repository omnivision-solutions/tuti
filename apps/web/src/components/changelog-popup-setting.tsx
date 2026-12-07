"use client";

import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef } from "react";
import { toast } from "sonner";

import { useCustomizeForm } from "@/components/customize-shell";
import { SettingRow, SettingsCard } from "@/components/settings-card";
import { FieldError } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { errorMessage, useTRPCClient } from "@/components/trpc";

/** Settings → Changelog's Announcements: the widget's announcement popup (widget.update's `popup` alone), saved by the page's "Save changes". */
export function ChangelogPopupSetting({ projectSlug, popup }: { projectSlug: string; popup: boolean }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  // Saved elsewhere meanwhile (another tab, the API), the switch follows where it isn't switched here (before the form
  // compares with what's saved, in useCustomizeForm's effect).
  const field = useRef<HTMLInputElement>(null);
  const was = useRef(popup);
  useLayoutEffect(() => {
    if (field.current?.checked === was.current) {
      field.current.checked = popup;
    }
    was.current = popup;
  }, [popup]);
  const { state, form } = useCustomizeForm({
    saved: popup ? [["popup", "on"]] : [],
    save: async (_prev, formData) => {
      try {
        await trpc.widget.update.mutate({ project: projectSlug, popup: formData.get("popup") === "on" });
      } catch (error) {
        return { error: errorMessage(error) };
      }
      toast.success("Announcements saved");
      router.refresh();
      return {};
    },
  });
  return (
    <SettingsCard id="announcements" title="Announcements">
      <form {...form}>
        <SettingRow
          label="Announcement popup"
          htmlFor="changelog-popup"
          description="A new entry pops up by the widget's button, once."
          info="For returning visitors who haven't seen it. Public portals only."
          inline
        >
          <Switch ref={field} id="changelog-popup" name="popup" autoComplete="off" aria-describedby="changelog-popup-description" defaultChecked={popup} />
        </SettingRow>
        {state.error && <FieldError className="px-4 pb-3.5 @min-[34rem]/settings:px-5">{state.error}</FieldError>}
      </form>
    </SettingsCard>
  );
}
