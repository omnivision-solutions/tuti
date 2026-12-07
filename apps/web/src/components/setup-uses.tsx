"use client";

import type { Product } from "@tuti/db";
import { BookOpenIcon, CircleCheckIcon, InboxIcon, LightbulbIcon, MegaphoneIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { PRODUCTS } from "@/components/product-switches";
import { Button } from "@/components/ui/button";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import type { ProjectUse } from "@/lib/project-uses";

// Each product's icon in the sidebar, and what it is.
const ABOUT: Record<Product, { icon: typeof InboxIcon; description: string }> = {
  INBOX: { icon: InboxIcon, description: "A shared inbox" },
  FEEDBACK: { icon: LightbulbIcon, description: "Posts, votes and a roadmap" },
  CHANGELOG: { icon: MegaphoneIcon, description: "What's new" },
  HELP_CENTER: { icon: BookOpenIcon, description: "Articles with AI answers" },
};

// Each product's old pick (project.update's `uses`), which the previous release's sample content reads during a deploy.
const USES: Record<Product, ProjectUse> = { INBOX: "support", FEEDBACK: "feedback", CHANGELOG: "changelog", HELP_CENTER: "docs" };

/**
 * The first run's "What will you use?": several at once, ticked as the products' switches are (all on to begin with),
 * saved as the switches (project.update's `products`: an unticked one is off everywhere; nothing ticked, every one on)
 * before the next step, with sample content for those on if asked (`offerSample`: a team starting fresh, with none yet).
 */
export function SetupUses({ projectSlug, products, offerSample, next, skip }: { projectSlug: string; products: Record<Product, boolean>; offerSample: boolean; next: string; skip: ReactNode }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // Nothing ticked with every product on, Continue would do only what Skip does: it waits for a tick. (With one off,
  // unticking them all still saves: every product on.)
  const allOn = PRODUCTS.every(([product]) => products[product]);
  const formRef = useRef<HTMLFormElement>(null);
  const [ticked, setTicked] = useState(true);
  const recount = () => {
    const form = new FormData(formRef.current!);
    setTicked(form.has("products") || form.has("sample"));
  };
  // The switches as stored. A step that fails refreshes the page too (its switches may have saved, or not), and a switch
  // whose stored value changed, here or elsewhere, gets its tick moved to match: a retry sends only what differs.
  const shown = useRef(products);
  useEffect(() => {
    for (const [product] of PRODUCTS) {
      if (products[product] !== shown.current[product]) {
        const box = formRef.current?.querySelector<HTMLInputElement>(`input[name="products"][value="${product}"]`);
        if (box) box.checked = products[product];
      }
    }
    shown.current = products;
    // Boxes ticked before the page came alive count too.
    recount();
  }, [products]);
  return (
    <form
      ref={formRef}
      className="contents"
      onChange={recount}
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const ticked = form.getAll("products");
        startTransition(async () => {
          try {
            // The picks as the switches (nothing ticked: all on), sending only those the team changed here, so a switch
            // changed elsewhere since the page loaded stays as it is; then the samples for those on, if asked for.
            const picked = PRODUCTS.map(([product]) => [product, ticked.length === 0 || ticked.includes(product)] as const);
            await trpc.project.update.mutate({
              project: projectSlug,
              products: Object.fromEntries(picked.filter(([product, on]) => on !== products[product])),
              // For the previous release's sample content during a deploy; goes with the `uses` column (docs/plan.md).
              uses: ticked.map((product) => USES[product as Product]),
            });
            if (form.has("sample")) {
              await trpc.sampleContent.add.mutate({ project: projectSlug });
            }
          } catch (error) {
            toast.error(errorMessage(error));
            router.refresh();
            return;
          }
          // The step as saved, should Back bring it again (the picks ticked, no second offer of samples); then on.
          router.refresh();
          router.push(next);
        });
      }}
    >
      <p id="setup-uses-off" className="-mt-2 text-sm text-muted-foreground">
        Anything unticked is off everywhere until you switch it on in Settings; none ticked turns them all on.
      </p>
      <div role="group" aria-label="What will you use? Pick any" aria-describedby="setup-uses-off" className="grid gap-2 sm:grid-cols-2">
        {PRODUCTS.map(([product, label]) => {
          const { icon: Icon, description } = ABOUT[product];
          return (
            // A native checkbox, invisible over its tile (a click anywhere on it ticks it); the tile shows the tick and the focus.
            <label
              key={product}
              className="group/use relative flex cursor-pointer items-start gap-3 rounded-xl border p-3 pr-9 transition-colors hover:bg-muted/50 has-checked:border-primary has-checked:bg-soft has-checked:ring-1 has-checked:ring-primary has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
            >
              <input
                type="checkbox"
                name="products"
                value={product}
                defaultChecked={products[product]}
                className="absolute inset-0 size-full cursor-pointer appearance-none rounded-xl opacity-0"
              />
              <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-card ring-1 ring-border">
                <Icon className="size-4.5" />
              </span>
              <CircleCheckIcon aria-hidden className="absolute top-3 right-3 hidden size-4.5 text-primary group-has-checked/use:block" />
              <span className="flex min-w-0 flex-col">
                <span className="text-sm font-medium">{label}</span>
                <span className="text-sm text-muted-foreground">{description}</span>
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
        <Button type="submit" disabled={pending || (!ticked && allOn)} focusableWhenDisabled>
          {pending ? "Saving…" : "Continue"}
        </Button>
      </div>
    </form>
  );
}
