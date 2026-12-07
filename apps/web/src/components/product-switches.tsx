"use client";

import type { Product } from "@tuti/db";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { SettingRow, SettingsCard } from "@/components/settings-card";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { Switch } from "@/components/ui/switch";

/** The products in the sidebar's order, by the names the team reads. */
export const PRODUCTS: [Product, string][] = [
  ["INBOX", "Inbox"],
  ["FEEDBACK", "Feedback"],
  ["CHANGELOG", "Changelog"],
  ["HELP_CENTER", "Help center"],
];

/** Each product's off line: hidden everywhere, and what stops with it. */
const OFF: Record<Product, string> = {
  INBOX: "Off: hidden, and new emails and messages aren't received",
  FEEDBACK: "Off: hidden, and the API refuses its posts",
  CHANGELOG: "Off: hidden, and the API refuses its entries",
  HELP_CENTER: "Off: hidden, and Tuti AI stops answering from its articles",
};

/** Settings → General's Products: each product's switch (project.update's `products`), saved as it changes. */
export function ProductSwitches({ projectSlug, products }: { projectSlug: string; products: Record<Product, boolean> }) {
  return (
    <SettingsCard title="Products">
      {PRODUCTS.map(([product, label]) => (
        <ProductSwitch key={product} projectSlug={projectSlug} product={product} label={label} on={products[product]} />
      ))}
    </SettingsCard>
  );
}

function ProductSwitch({ projectSlug, product, label, on }: { projectSlug: string; product: Product; label: string; on: boolean }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [checked, setChecked] = useState(on);
  const id = `product-${product.toLowerCase().replace("_", "-")}`;
  const off = OFF[product];
  return (
    <SettingRow label={label} description={checked ? "On" : off} htmlFor={id} inline>
      <Switch
        id={id}
        aria-describedby={`${id}-description`}
        checked={checked}
        // Not disabled while saving, which would drop keyboard focus: it takes no second change until then.
        aria-disabled={pending || undefined}
        onChange={(event) => {
          if (pending) {
            return;
          }
          const next = event.currentTarget.checked;
          setChecked(next);
          startTransition(async () => {
            try {
              await trpc.project.update.mutate({ project: projectSlug, products: { [product]: next } });
            } catch (error) {
              setChecked(!next);
              toast.error(errorMessage(error));
              return;
            }
            toast.success(`${label} ${next ? "on" : "off"}`);
            // Its sidebar section and Settings group come and go with it.
            router.refresh();
          });
        }}
      />
    </SettingRow>
  );
}
