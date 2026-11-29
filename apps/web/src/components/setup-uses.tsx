"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { CardContent, CardFooter } from "@/components/ui/card";
import { PROJECT_USES, type ProjectUse } from "@/lib/project-uses";
import { errorMessage, useTRPCClient } from "@/components/trpc";

/** The first run's "What will you use?": several at once, saved on the project before the next step, with sample content for them if asked. */
export function SetupUses({ projectSlug, picked, sample, next, skip }: { projectSlug: string; picked: string[]; sample: boolean; next: string; skip: ReactNode }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // Nothing ticked and nothing saved before, Continue would do only what Skip does: it waits for a tick. (Unticking
  // earlier picks still saves, bringing back all of Get set up.)
  const formRef = useRef<HTMLFormElement>(null);
  const [ticked, setTicked] = useState(picked.length > 0);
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
            // Home's "Get set up" follows the picks (project.update's `uses`); then the samples, if asked for.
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
      <CardContent role="group" aria-label="What will you use? Pick any" className="grid gap-3 sm:grid-cols-2">
        {(Object.entries(PROJECT_USES) as [ProjectUse, (typeof PROJECT_USES)[ProjectUse]][]).map(([key, use]) => (
          <label key={key} className="flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors hover:bg-muted/50 has-checked:border-primary has-checked:bg-soft">
            <input type="checkbox" name="uses" value={key} defaultChecked={picked.includes(key)} className="mt-0.5 size-4 accent-primary" />
            <span className="flex flex-col gap-0.5">
              <span className="text-sm font-medium">{use.label}</span>
              <span className="text-sm text-muted-foreground">{use.description}</span>
            </span>
          </label>
        ))}
      </CardContent>
      {!sample && (
        <CardContent>
          <label className="flex cursor-pointer items-start gap-3">
            <input type="checkbox" name="sample" className="mt-0.5 size-4 accent-primary" />
            <span className="flex flex-col gap-0.5">
              <span className="text-sm font-medium">Add sample content to try things with</span>
              <span className="text-sm text-muted-foreground">For what you pick, labelled Sample. Remove it from Home when you&apos;re done.</span>
            </span>
          </label>
        </CardContent>
      )}
      <CardFooter className="justify-end gap-2">
        {skip}
        <Button type="submit" disabled={pending || (!ticked && picked.length === 0)} focusableWhenDisabled>
          {pending ? "Saving…" : "Continue"}
        </Button>
      </CardFooter>
    </form>
  );
}
