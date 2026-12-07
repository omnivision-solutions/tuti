"use client";

import { BookOpenIcon, CircleCheckIcon, InboxIcon, LightbulbIcon, MegaphoneIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { PROJECT_USES, type ProjectUse } from "@/lib/project-uses";
import { errorMessage, useTRPCClient } from "@/components/trpc";

// Each part's icon in the sidebar.
const ICONS = { feedback: LightbulbIcon, docs: BookOpenIcon, changelog: MegaphoneIcon, support: InboxIcon } satisfies Record<ProjectUse, unknown>;

/**
 * The first run's "What will you use?": several at once (all four until some are saved), saved on the project before
 * the next step, with sample content for them if asked (`offerSample`: a team starting fresh, with none yet).
 */
export function SetupUses({ projectSlug, picked, offerSample, next, skip }: { projectSlug: string; picked: string[]; offerSample: boolean; next: string; skip: ReactNode }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // Nothing ticked and nothing saved before, Continue would do only what Skip does: it waits for a tick. (Unticking
  // earlier picks still saves: sample content for everything.)
  const formRef = useRef<HTMLFormElement>(null);
  const [ticked, setTicked] = useState(true);
  const recount = () => {
    const form = new FormData(formRef.current!);
    setTicked(form.has("uses") || form.has("sample"));
  };
  // Boxes ticked before the page came alive count too.
  useEffect(recount, []);
  return (
    <form
      ref={formRef}
      className="contents"
      onChange={recount}
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const uses = form.getAll("uses").map(String);
        startTransition(async () => {
          try {
            // The picks steer sample content until ST41 (project.update's `uses`; Home follows the switches); then the samples, if asked for.
            await trpc.project.update.mutate({ project: projectSlug, uses: uses as ProjectUse[] });
            if (form.has("sample")) {
              await trpc.sampleContent.add.mutate({ project: projectSlug });
            }
          } catch (error) {
            toast.error(errorMessage(error));
            return;
          }
          // The step as saved, should Back bring it again (the picks ticked, no second offer of samples); then on.
          router.refresh();
          router.push(next);
        });
      }}
    >
      <div role="group" aria-label="What will you use? Pick any" className="grid gap-2 sm:grid-cols-2">
        {(Object.entries(PROJECT_USES) as [ProjectUse, (typeof PROJECT_USES)[ProjectUse]][]).map(([key, use]) => {
          const Icon = ICONS[key];
          return (
            // A native checkbox, invisible over its tile (a click anywhere on it ticks it); the tile shows the tick and the focus.
            <label
              key={key}
              className="group/use relative flex cursor-pointer items-start gap-3 rounded-xl border p-3 pr-9 transition-colors hover:bg-muted/50 has-checked:border-primary has-checked:bg-soft has-checked:ring-1 has-checked:ring-primary has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
            >
              <input
                type="checkbox"
                name="uses"
                value={key}
                defaultChecked={picked.length === 0 || picked.includes(key)}
                className="absolute inset-0 size-full cursor-pointer appearance-none rounded-xl opacity-0"
              />
              <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-card ring-1 ring-border">
                <Icon className="size-4.5" />
              </span>
              <CircleCheckIcon aria-hidden className="absolute top-3 right-3 hidden size-4.5 text-primary group-has-checked/use:block" />
              <span className="flex min-w-0 flex-col">
                <span className="text-sm font-medium">{use.label}</span>
                <span className="text-sm text-muted-foreground">{use.description}</span>
              </span>
            </label>
          );
        })}
      </div>
      {offerSample && (
        <label className="flex w-fit cursor-pointer items-center gap-2.5 text-sm font-medium">
          <input type="checkbox" name="sample" className="size-4 accent-primary" />
          Add sample content to try things with
        </label>
      )}
      <div className="flex items-center justify-end gap-2">
        {skip}
        <Button type="submit" disabled={pending || (!ticked && picked.length === 0)} focusableWhenDisabled>
          {pending ? "Saving…" : "Continue"}
        </Button>
      </div>
    </form>
  );
}
