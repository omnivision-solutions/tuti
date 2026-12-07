"use client";

import { ArrowRightIcon, InfoIcon, MoreHorizontalIcon } from "lucide-react";
import { startTransition, useActionState, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { usePreview } from "@/components/customize-shell";
import { SettingBlock, SettingsCard } from "@/components/settings-card";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { keepingFields } from "@/lib/forms";
import type { FormState } from "@/server/form-state";

type Redirect = { id: string; from: string; to: string; hidden?: true };

const OLD_ADDRESS = "redirect-from";
const NEW_ADDRESS = "redirect-to";

/**
 * Settings → Help center → Old addresses (see the redirects.* operations): old addresses on the portal, and where they now go.
 * `prefill`: an old address to fill in (redirectLink's), with focus on the new one.
 */
export function RedirectsSettings({
  projectSlug,
  redirects,
  max,
  imported,
  prefill,
}: {
  projectSlug: string;
  redirects: Redirect[];
  max: number;
  imported: number;
  prefill?: string | null;
}) {
  const preview = usePreview();
  const trpc = useTRPCClient();
  const form = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState<FormState, FormData>(async (_prev, formData) => {
    try {
      await trpc.redirects.create.mutate({ project: projectSlug, from: String(formData.get("from") ?? ""), to: String(formData.get("to") ?? "") });
    } catch (error) {
      return { error: errorMessage(error) };
    }
    toast.success("Redirect added");
    form.current?.reset();
    preview.reload();
    return {};
  }, {});
  // One deleted: its row, and the ⋯ menu that had focus, is gone (or the imported ones removed, and their row with
  // its button). Focus goes to the form's first field. Only where it was lost: one a teammate deleted leaves focus where it is.
  // Each count on its own: one of the team's deleted while an import adds its own still dropped focus.
  const count = useRef({ own: redirects.length, imported });
  useEffect(() => {
    if ((redirects.length < count.current.own || imported < count.current.imported) && document.activeElement === document.body) {
      document.getElementById(OLD_ADDRESS)?.focus();
    }
    count.current = { own: redirects.length, imported };
  }, [redirects.length, imported]);
  // Set, not a defaultValue: the form's reset after saving it empties the field.
  useEffect(() => {
    const from = form.current?.elements.namedItem("from");
    if (prefill && from instanceof HTMLInputElement) {
      from.value = prefill;
      document.getElementById(NEW_ADDRESS)?.focus();
    }
  }, [prefill]);
  return (
    <SettingsCard
      id="redirects"
      title={
        <>
          Old addresses{" "}
          <span className="font-normal text-muted-foreground">
            {redirects.length} of {max}
          </span>{" "}
          {/* What each field takes, as a row's ⓘ: on hover or a press. */}
          <Popover>
            <PopoverTrigger openOnHover aria-label="More about redirects" className="inline-flex rounded-full align-middle text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
              <InfoIcon aria-hidden className="size-3.5" />
            </PopoverTrigger>
            <PopoverContent className="max-w-72 p-3 text-sm font-normal">
              The old address is a path on your portal, or a whole address of your old site: its path is taken. The new one is a path of your portal, or a full
              https:// address.
            </PopoverContent>
          </Popover>
        </>
      }
    >
      <SettingBlock className="gap-2">
        {/* One line: old → new → Add, in a card 30rem wide or more. Narrower, down to Help center's beside its preview at
            1280px (351px): old → new on one line, each about half the card, and Add on its own line under them. Narrower
            still (a phone's, or that column on a smaller laptop): one under another, each under its label. */}
        <form ref={form} {...keepingFields(action)} className="flex flex-col gap-2 @min-[21.75rem]/settings:flex-row @min-[21.75rem]/settings:flex-wrap @min-[21.75rem]/settings:items-center">
          {/* Their labels show where the fields are one under another (no arrow between them there); on one line the placeholders and the arrow say it. */}
          <label htmlFor={OLD_ADDRESS} className="text-sm font-medium @min-[21.75rem]/settings:sr-only">
            Old address
          </label>
          <Input
            id={OLD_ADDRESS}
            name="from"
            required
            maxLength={2000}
            placeholder="Old address: /hc/en-us/articles/123-billing"
            autoComplete="off"
            aria-invalid={state.error ? true : undefined}
            aria-describedby={state.error ? "redirect-error" : undefined}
            className="min-w-0 @min-[21.75rem]/settings:flex-1"
          />
          <ArrowRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground @max-[21.75rem]/settings:hidden" />
          <label htmlFor={NEW_ADDRESS} className="text-sm font-medium @min-[21.75rem]/settings:sr-only">
            New address
          </label>
          <Input
            id={NEW_ADDRESS}
            name="to"
            required
            maxLength={2000}
            placeholder="New address: /help/billing"
            autoComplete="off"
            aria-invalid={state.error ? true : undefined}
            aria-describedby={state.error ? "redirect-error" : undefined}
            className="min-w-0 @min-[21.75rem]/settings:flex-1"
          />
          <Button type="submit" variant="outline" disabled={pending} focusableWhenDisabled aria-label={pending ? undefined : "Add redirect"} className="@max-[30rem]/settings:w-full">
            {pending ? "Adding…" : "Add"}
          </Button>
        </form>
        {state.error && <FieldError id="redirect-error">{state.error}</FieldError>}
      </SettingBlock>
      {redirects.length === 0 ? (
        <SettingBlock>
          <p className="text-sm text-muted-foreground">
            {imported > 0 ? "None of your own yet." : "No redirects yet. Send your old help center's addresses to the new ones, so links and search results keep working."}
          </p>
        </SettingBlock>
      ) : (
        <ul aria-label="Redirects" className="flex flex-col divide-y">
          {redirects.map((redirect) => (
            <RedirectRow key={redirect.id} projectSlug={projectSlug} redirect={redirect} />
          ))}
        </ul>
      )}
      {imported > 0 && <ImportedRedirects projectSlug={projectSlug} count={imported} />}
    </SettingsCard>
  );
}

/** An import's old addresses (redirects.list's `imported`): how many, and Remove imported redirects, which asks first. */
function ImportedRedirects({ projectSlug, count }: { projectSlug: string; count: number }) {
  const [open, setOpen] = useState(false);
  const [pending, startRemoving] = useTransition();
  const preview = usePreview();
  const trpc = useTRPCClient();
  const many = `${count.toLocaleString("en")} imported redirect${count === 1 ? "" : "s"}`;
  return (
    <SettingBlock className="flex-row flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <p className="text-sm">
        {many}
        <span className="block text-muted-foreground">Your old help center&apos;s addresses, in each language.</span>
      </p>
      <Button variant="outline" size="sm" disabled={pending} focusableWhenDisabled onClick={() => setOpen(true)}>
        Remove imported redirects
      </Button>
      <AlertDialog open={open} onOpenChange={(next) => (next || !pending) && setOpen(next)}>
        <AlertDialogContent closeDisabled={pending}>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {many}?</AlertDialogTitle>
            <AlertDialogDescription>Links to your old help center&apos;s addresses will no longer reach their pages here. Your own redirects stay.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={pending}
              focusableWhenDisabled
              onClick={() =>
                startRemoving(async () => {
                  try {
                    await trpc.redirects.removeImported.mutate({ project: projectSlug });
                  } catch (error) {
                    toast.error(errorMessage(error));
                    return;
                  }
                  // In a transition, so it closes with the refresh that takes the row away (#1307).
                  startTransition(() => setOpen(false));
                  toast.success("Imported redirects removed");
                  preview.reload();
                })
              }
            >
              Remove
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingBlock>
  );
}

/** A redirect's ⋯ menu: Delete, which asks first. */
function RedirectRow({ projectSlug, redirect }: { projectSlug: string; redirect: Redirect }) {
  const [open, setOpen] = useState(false);
  const [pending, startDeleting] = useTransition();
  const preview = usePreview();
  const trpc = useTRPCClient();
  return (
    <li className="flex items-center gap-2 px-4 py-2.5 @min-[34rem]/settings:px-5">
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 font-mono text-xs leading-5">
        <code className="break-all">{redirect.from}</code>
        <span className="flex min-w-0 items-start gap-2 text-muted-foreground">
          <ArrowRightIcon aria-label="goes to" className="mt-1 size-3.5 shrink-0" />
          <code className="break-all">{redirect.to}</code>
        </span>
        {/* A help center page is at its old address now (/help): the page shows there (docs/plan.md ST6). */}
        {redirect.hidden && <span className="font-sans text-muted-foreground">Hidden by a help center page</span>}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" disabled={pending} focusableWhenDisabled aria-label={`Actions for the redirect from ${redirect.from}`} />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-32">
          <DropdownMenuItem variant="destructive" onClick={() => setOpen(true)}>
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={open} onOpenChange={(next) => (next || !pending) && setOpen(next)}>
        <AlertDialogContent closeDisabled={pending}>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this redirect?</AlertDialogTitle>
            <AlertDialogDescription>
              Visitors to <code className="break-all">{redirect.from}</code> will no longer be sent to <code className="break-all">{redirect.to}</code>.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={pending}
              focusableWhenDisabled
              onClick={() =>
                startDeleting(async () => {
                  try {
                    await trpc.redirects.delete.mutate({ project: projectSlug, id: redirect.id });
                  } catch (error) {
                    toast.error(errorMessage(error));
                    return;
                  }
                  // In a transition, so it closes with the refresh that takes the row away (#1307).
                  startTransition(() => setOpen(false));
                  toast.success("Redirect deleted");
                  preview.reload();
                })
              }
            >
              Delete redirect
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}
