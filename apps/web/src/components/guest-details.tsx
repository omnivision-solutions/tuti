"use client";

import { useTranslations } from "next-intl";
import { useId } from "react";

import { SignInLink } from "@/components/sign-in-link";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { GUEST_EMAIL } from "@/lib/guest-email";
import { cn } from "@/lib/utils";

/** What a guest (someone not signed in, where the project takes guests: server/guests.ts) gives, both optional. */
export type GuestDetails = { name?: string; email?: string };

/** The guest's details in a form with GuestFields: only those typed. */
export function guestDetailsOf(form: FormData): GuestDetails {
  const name = String(form.get("guestName") ?? "").trim();
  const email = String(form.get("guestEmail") ?? "").trim();
  return { ...(name && { name }), ...(email && { email }) };
}

/** Whether the server takes the email they typed (none: yes). */
export const guestEmailTaken = (details: GuestDetails) => !details.email || GUEST_EMAIL.safeParse(details.email).success;

/** A guest's name and email, both optional: side by side, stacked on phones (and always, `stacked`). */
export function GuestFields({ stacked = false }: { stacked?: boolean }) {
  const t = useTranslations("feedback");
  const id = useId();
  return (
    <div className={cn("grid gap-3", !stacked && "sm:grid-cols-2")}>
      <Field>
        <FieldLabel htmlFor={`${id}-name`}>{t("guestName")}</FieldLabel>
        <Input id={`${id}-name`} name="guestName" maxLength={100} autoComplete="name" />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-email`}>{t("guestEmail")}</FieldLabel>
        <Input id={`${id}-email`} name="guestEmail" type="email" maxLength={320} autoComplete="email" onInput={(event) => event.currentTarget.setCustomValidity("")} />
      </Field>
    </div>
  );
}

/**
 * A guest's first vote: their name and email (both optional), or signing in instead (not in the widget, `signIn` false:
 * the portal's sign-in can't hand the widget's guest over, and the customer's page signs people in there).
 */
export function GuestVoteDialog({
  open,
  onOpenChange,
  onVote,
  signIn = true,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onVote: (details: GuestDetails) => void;
  signIn?: boolean;
}) {
  const t = useTranslations("feedback");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-4 p-5">
        <DialogHeader>
          <DialogTitle className="text-lg">{t("voteAsGuest")}</DialogTitle>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const details = guestDetailsOf(new FormData(event.currentTarget));
            // The server's own check first: refused there, the dialog would be gone with what was typed.
            if (!guestEmailTaken(details)) {
              const email = event.currentTarget.elements.namedItem("guestEmail") as HTMLInputElement;
              email.setCustomValidity(t("guestEmailInvalid"));
              email.reportValidity();
              return;
            }
            onVote(details);
          }}
        >
          <GuestFields stacked />
          <Button type="submit" className="font-semibold">
            {t("upvote")}
          </Button>
          {signIn && (
            <p className="text-center text-sm text-muted-foreground">
              {t.rich("guestSignIn", { link: (chunks) => <SignInLink className="font-medium text-foreground underline underline-offset-[3px]">{chunks}</SignInLink> })}
            </p>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}
