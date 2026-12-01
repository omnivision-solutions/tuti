"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";

import { ImageField } from "@/components/branding-settings";
import { ColorField } from "@/components/color-field";
import { PortalPreview, useCustomizeForm, usePreview, usePreviewPage } from "@/components/customize-shell";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { Button } from "@/components/ui/button";
import { FieldError, FieldLabel } from "@/components/ui/field";

/** The first run's question and portal, sharing what's picked but not saved (usePreviewPage): leaving with it asks first. */
export function SetupPreviewPage({ children }: { children: ReactNode }) {
  const { provider, leaveDialog } = usePreviewPage("your logo and colour");
  return provider(
    <>
      {children}
      {leaveDialog}
    </>,
  );
}

/** The portal in the first run's frame, with what's picked but not saved (the brand step's logo and colour). */
export function SetupPortalPreview(props: Omit<Parameters<typeof PortalPreview>[0], "draft">) {
  return <PortalPreview {...props} draft={usePreview().draft} />;
}

const text = (data: FormData, name: string) => {
  const value = data.get(name);
  return typeof value === "string" ? value : "";
};

/**
 * The first run's "Make it yours": the logo and accent colour of Settings → Branding (branding.update), shown in the
 * portal beside it as they change. Finish saves them and opens Home; Skip opens Home without saving.
 */
export function SetupBrand({ projectSlug, logo, color, defaultColor, home }: { projectSlug: string; logo: { id: string; url: string } | null; color: string; defaultColor: string; home: string }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [uploading, setUploading] = useState(0);
  const { state, form, pending, dirty } = useCustomizeForm({
    save: (_prev, data) =>
      // Nothing changed: nothing to save.
      dirty
        ? trpc.branding.update.mutate({ project: projectSlug, logo: text(data, "logo") || null, color: text(data, "color") }).then(
            () => ({}),
            (error: unknown) => ({ error: errorMessage(error) }),
          )
        : Promise.resolve({}),
    onSaved: () => {
      // Home with what's saved (its "Add your logo and colour" ticked).
      router.refresh();
      router.push(home);
    },
    toDraft: (data) => ({
      color: text(data, "color") === defaultColor ? null : text(data, "color") || null,
      logo: text(data, "logoUrl") ? { url: text(data, "logoUrl") } : null,
    }),
    busy: uploading > 0,
  });

  return (
    <form {...form} className="flex flex-col gap-5">
      <ImageField projectSlug={projectSlug} name="logo" label="Logo" image={logo} look="light" onBusy={(delta) => setUploading((count) => count + delta)} />
      <div className="flex flex-col gap-2">
        <FieldLabel htmlFor="brand-color">Colour</FieldLabel>
        <ColorField id="brand-color" name="color" label="Colour" color={color} defaultColor={defaultColor} />
      </div>
      {state.error && <FieldError>{state.error}</FieldError>}
      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" onClick={() => router.push(home)}>
          Skip
        </Button>
        <Button type="submit" disabled={pending || uploading > 0} focusableWhenDisabled>
          {pending ? "Saving…" : "Finish"}
        </Button>
      </div>
    </form>
  );
}
