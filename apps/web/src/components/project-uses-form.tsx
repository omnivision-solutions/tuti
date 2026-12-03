"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { useCustomizeForm, useFieldChanged } from "@/components/customize-shell";
import { SettingRow } from "@/components/settings-card";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { PROJECT_USE_KEYS, PROJECT_USES, type ProjectUse } from "@/lib/project-uses";

/**
 * Settings → General's "What you use" row (project.update's `uses`, the first run's picks), saved by the page's "Save
 * changes". None saved means all four, as everywhere it's read, and none is never saved from here: the last one
 * ticked can't be unticked. While a save runs the boxes wait, so no tick is made on top of one: not natively disabled,
 * which would drop the keyboard's focus from the box it's on.
 */
export function ProjectUsesForm({ projectSlug, uses }: { projectSlug: string; uses: string[] }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const saved = uses.length > 0 ? PROJECT_USE_KEYS.filter((key) => uses.includes(key)) : PROJECT_USE_KEYS;
  const [ticked, setTicked] = useState<ProjectUse[]>(saved);
  // Saved elsewhere meanwhile (another tab, a teammate): the boxes follow where none was changed here; a change not
  // saved yet stays, still to save (as the name above keeps what's typed).
  const [savedWas, setSavedWas] = useState(saved.join());
  if (savedWas !== saved.join()) {
    setSavedWas(saved.join());
    if (ticked.join() === savedWas) {
      setTicked(saved);
    }
  }
  // The form's one field: a disabled box (the last one ticked) is left out of a form's data.
  const field = useRef<HTMLInputElement>(null);
  useFieldChanged(field, ticked.join());
  const { form, pending } = useCustomizeForm({
    saved: [["uses", saved.join()]],
    save: async (_prev, formData) => {
      try {
        await trpc.project.update.mutate({ project: projectSlug, uses: String(formData.get("uses")).split(",") as ProjectUse[] });
      } catch (error) {
        toast.error(errorMessage(error));
        return { error: errorMessage(error) };
      }
      toast.success("Saved");
      // Home follows them.
      router.refresh();
      return {};
    },
  });
  return (
    <SettingRow label="What you use" description="Home shows the steps and numbers for these." info="At least one stays ticked.">
      <form {...form}>
        <input ref={field} type="hidden" name="uses" value={ticked.join()} />
        <fieldset>
          <legend className="sr-only">What you use</legend>
          <div className="grid grid-cols-2 gap-x-5 gap-y-1 @min-[34rem]/settings:flex @min-[34rem]/settings:flex-wrap">
            {PROJECT_USE_KEYS.map((key) => (
              <label key={key} className="flex min-h-8 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={ticked.includes(key)}
                  disabled={ticked.length === 1 && ticked[0] === key}
                  aria-disabled={pending || undefined}
                  onChange={(event) => {
                    if (!pending) {
                      setTicked(PROJECT_USE_KEYS.filter((use) => (use === key ? event.target.checked : ticked.includes(use))));
                    }
                  }}
                  className="size-4 accent-primary aria-disabled:opacity-50"
                />
                {PROJECT_USES[key].label}
              </label>
            ))}
          </div>
        </fieldset>
      </form>
    </SettingRow>
  );
}
