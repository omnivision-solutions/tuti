import { CheckIcon } from "lucide-react";
import Link from "@/components/link";

import { SettingRow, SettingsCard } from "@/components/settings-card";
import { buttonVariants } from "@/components/ui/button";

/**
 * A product's first Settings page opens on its status (docs/design.md → Settings rows): "<Product> is on", one line on
 * what that means. Its switch joins it with Project › General's (ST8); until then a product's page is only there while
 * it's on.
 */
export function ProductStatus({ product, children }: { product: string; children: string }) {
  return (
    <section aria-label={`${product} status`} className="flex flex-col gap-1 rounded-xl bg-soft px-4 py-3.5 ring-1 ring-border @min-[48rem]/app:px-5">
      <p className="flex items-center gap-2 font-semibold">
        <span aria-hidden className="size-2 rounded-full bg-primary" />
        {product} is on
      </p>
      <p className="text-sm text-muted-foreground">{children}</p>
    </section>
  );
}

export type SetupStep = { title: string; description: string; action: string; href: string; done: boolean };

/** Then its short list of setup steps: each done one ticked, the rest with a button to where it's done. */
export function SetupSteps({ steps }: { steps: SetupStep[] }) {
  const done = steps.filter((step) => step.done).length;
  return (
    <SettingsCard id="set-up" title="Set up" action={<span className="text-sm text-muted-foreground">{`${done} of ${steps.length} done`}</span>}>
      {steps.map((step, index) => (
        // The step's title describes its button, which alone says only "Set up" or "Connect".
        <SettingRow key={step.title} label={<span id={`set-up-${index}`}>{step.title}</span>} description={step.description} inline>
          {step.done ? (
            <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <CheckIcon aria-hidden className="size-4 text-primary" />
              Done
            </span>
          ) : (
            <Link href={step.href} aria-describedby={`set-up-${index}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
              {step.action}
            </Link>
          )}
        </SettingRow>
      ))}
    </SettingsCard>
  );
}
