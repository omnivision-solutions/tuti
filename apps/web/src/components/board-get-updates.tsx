import { BellIcon, RssIcon } from "lucide-react";
import Link from "@/components/link";

import { changelogByEmail } from "@/components/changelog-pages";
import { SignInLink } from "@/components/sign-in-link";
import { Button, buttonVariants } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ResendVerificationButton } from "@/components/resend-verification-button";
import { cn } from "@/lib/utils";
import { pageTranslator, portalLinks } from "@/lib/portal-request";
import type { Reach } from "@tuti/jobs";

/**
 * Feedback's Get updates (a board, the boards' overview): a popover saying where the reader stands, the changelog by email,
 * its page and feed (while it's on). Read once, drawn by the function it returns: `round`, a round bell in the header's row; else the bell
 * and its words (phones, under the list). `voter`: whether they may vote here, `reach` whether the shipped email would
 * reach them (the page's read says both, and whether the changelog is on); `back`: where confirming their email comes back to. (A function, not an async
 * component: pages are rendered to HTML in tests, which can't await one.)
 */
export async function boardGetUpdates({
  project,
  session,
  voter,
  reach,
  changelog,
  back,
}: {
  project: Parameters<typeof changelogByEmail>[0];
  session: { user: { email: string } } | null;
  voter: boolean;
  reach: { status: Reach["status"] } | null;
  /** Whether the changelog is on (the page's read says). */
  changelog: boolean;
  back: string;
}) {
  const [at, { t }] = await Promise.all([portalLinks(), pageTranslator("feedback")]);
  // Nothing of the changelog's while it's off (docs/plan.md ST37): its pages are missing, its reads refuse.
  const byEmail = changelog ? await changelogByEmail(project, true) : null;
  // A line of where they stand (below), else with the changelog off nothing to say: no bell (the team, say).
  const standing = !session || !voter || ["emailed", "unconfirmed", "optedOut", "turnedOff"].includes(reach?.status ?? "");
  return function getUpdates(round: boolean) {
    if (!changelog && !standing) {
      return null;
    }
    return (
    <Popover>
      <PopoverTrigger
        aria-label={round ? t("getUpdates") : undefined}
        render={
          <Button
            variant="outline"
            size={round ? "icon" : "default"}
            className={cn("shrink-0 text-muted-foreground hover:text-foreground", round ? "rounded-full" : "gap-1.5 font-medium")}
          />
        }
      >
        <BellIcon aria-hidden />
        {!round && t("getUpdates")}
      </PopoverTrigger>
      <PopoverContent align="end" aria-labelledby="get-updates" className="flex w-80 flex-col gap-3 p-4 text-sm">
        <h2 id="get-updates" className="font-sans text-[0.9375rem] font-semibold">
          {t("getUpdates")}
        </h2>
        {/* Only what holds for them: the team, someone the project's sign-on gave no address, or not a reader of a private portal hears nothing. */}
        {!session ? (
          <p className="text-muted-foreground">
            {t("voteToHear")}
          </p>
        ) : !voter ? (
          // Signed in through another project's single sign-on: as the vote buttons say.
          <p className="text-muted-foreground">
            {t.rich("signInToVoteLine", { link: (chunks) => <SignInLink className="text-foreground underline underline-offset-4">{chunks}</SignInLink> })}
          </p>
        ) : reach?.status === "emailed" ? (
          <p className="text-muted-foreground">
            {t("voteToGetEmail")}
          </p>
        ) : reach?.status === "unconfirmed" ? (
          <div className="flex flex-col items-start gap-1">
            <p className="text-muted-foreground">
              {t("confirmToHear")}
            </p>
            <ResendVerificationButton email={session.user.email} callbackURL={at(back)} />
          </div>
        ) : reach?.status === "optedOut" || reach?.status === "turnedOff" ? (
          // All of the project's emails, or those about ideas they vote on: either way, their Account turns them back on.
          <p className="text-muted-foreground">
            <Link href={at("/account")} className="text-foreground underline underline-offset-4">
              {t("unsubscribed")}
            </Link>
          </p>
        ) : null}
        {byEmail}
        {changelog && (
          <div className="flex items-center justify-between gap-2">
            <Link href={at("/changelog")} className="font-medium text-foreground underline decoration-primary/55 decoration-[1.5px] underline-offset-[3px]">
              {t("readChangelog")}
            </Link>
            <a href={at("/changelog/rss.xml")} className={buttonVariants({ variant: "ghost", size: "sm", className: "text-muted-foreground" })}>
              <RssIcon aria-hidden /> {t("rss")}
            </a>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
  };
}
