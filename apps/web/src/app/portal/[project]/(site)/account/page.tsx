import type { Metadata } from "next";
import { emailConfigured } from "@tuti/email";
import { ChevronUpIcon, LightbulbIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";

import { EmailSettings } from "@/components/email-settings";
import { AccountSections } from "@/components/account-sections";
import { PortalAvatar } from "@/components/portal-avatar";
import { PortalPageHeader } from "@/components/portal-page-header";
import { StatusLabel } from "@/components/post-status-badge";
import { buttonVariants } from "@/components/ui/button";
import { VoteCount } from "@/components/vote-button";
import { VisibilityBadge } from "@/components/visibility-badge";
import { SignInLink } from "@/components/sign-in-link";
import { SignOutButton } from "@/components/user-menu";
import { ResendVerificationButton } from "@/components/resend-verification-button";
import { appUrl } from "@/lib/hosts";
import { postPath } from "@/lib/post-urls";
import { serverCaller } from "@/server/trpc/server";
import { pageTranslator, portalLanguage, portalLinks } from "@/lib/portal-request";
import { withLanguage } from "@/lib/language-addresses";
import { PRIVATE_PAGE } from "@/lib/portal-page-metadata";

/** For the reader alone: not for search engines. */
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await pageTranslator("account")).t("title"), ...PRIVATE_PAGE };
}

/** The signed-in person on this portal: who they're signed in as, their name (and Sign out), which emails the project sends them, and their posts and votes here. */
export default async function PortalAccountPage(props: PageProps<"/portal/[project]/account">) {
  const at = await portalLinks();
  // In the page's language: signing in comes back to it.
  const signIn = at(`/sign-in?${new URLSearchParams({ next: withLanguage((await portalLanguage()).prefix, "/account") })}`);
  const { project: slug } = await props.params;
  // Who's signed in, which of the project's emails they get (and why not), and their posts and votes here (account.portal).
  const read = await (await serverCaller(signIn)).account.portal({});
  if (!read.user || !read.preferences || !read.changelog) {
    redirect(signIn);
  }
  // Their posts and votes link to Feedback's pages: none while it's off (docs/plan.md ST37), when those are missing.
  const { user, preferences: saved, changelog, posts, votes, whyNot, sso, boards, feedback } = read;
  const project = { name: read.name };
  const never = whyNot === "unconfirmed" ? null : whyNot;
  // The portal's words in the page's language.
  const [{ t, language }, { t: f }] = await Promise.all([pageTranslator("account"), pageTranslator("feedback")]);
  // Its switch wherever the changelog is emailed to their address (changelogReach): the team's too, who get it like anyone.
  // Not to an address on the project's block list (nothing is emailed there), once it's proven theirs: the block is nobody else's business.
  const blockedHere = changelog.reach === "blocked" && changelog.proven;
  // While the project can't email its changelog (changelog.canEmail), only to turn it off.
  const changelogShown =
    changelog.reach !== null && changelog.reach !== "private" && !blockedHere && emailConfigured() && (changelog.canEmail || saved.changelog);
  const why = {
    team: <p>{t("noTeamEmails", { name: project.name })}</p>,
    elsewhere: (
      <p>
        {t.rich("elsewhere", {
          name: project.name,
          link: (chunks) => <SignInLink className="text-foreground underline underline-offset-4">{chunks}</SignInLink>,
        })}
      </p>
    ),
    notReader: <p>{t("notReader", { name: project.name })}</p>,
    noAddress: <p>{t("noAddress", { name: project.name })}</p>,
    blocked: <p>{t("blocked", { name: project.name })}</p>,
  };

  // A section of the page, its heading outside its card, as the section list jumps to it (AccountSections).
  const section = (id: string, title: string, description: ReactNode, children: ReactNode) => (
    // Focusable (not in the Tab order): the section list moves focus here, as a hash link would. Its margin is only 24px:
    // the portal's html already pads scrolling by the header's height, and the two add up (a jump stops it at the list's line).
    <section id={id} tabIndex={-1} role="region" aria-labelledby={`${id}-title`} className="flex scroll-mt-6 flex-col gap-3 outline-none">
      <div className="flex flex-col gap-0.5">
        <h2 id={`${id}-title`} className="font-heading text-lg font-semibold">
          {title}
        </h2>
        {description && <p className="text-[0.9375rem] text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  );
  // What they posted, what they voted for: rows on the paper, each with its votes and status; none, a soft fill with the way to the boards.
  const list = (items: typeof posts, empty: string, Icon: typeof ChevronUpIcon) =>
    items.length === 0 ? (
      <div className="flex flex-col items-center gap-3 rounded-xl bg-secondary px-4 py-8 text-center">
        <span aria-hidden className="grid size-10 place-items-center rounded-lg bg-card text-muted-foreground">
          <Icon className="size-4" />
        </span>
        <p className="text-[0.9375rem] text-muted-foreground">{empty}</p>
        {boards && (
          <Link href={at("/feedback")} className={buttonVariants({ variant: "ghost", className: "hover:bg-secondary-hover" })}>
            {t("browseIdeas")}
          </Link>
        )}
      </div>
    ) : (
      // Hairlines only between rows.
      <ul className="flex flex-col divide-y">
        {items.map((post) => (
          <li key={post.number} className="flex items-center gap-3 py-3">
            {post.status === "COMPLETED" ? (
              <VoteCount count={post.voteCount} shape="chip" />
            ) : (
              <p className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-secondary px-2.5 text-sm font-semibold tabular-nums">
                <ChevronUpIcon aria-hidden className="size-3.5 text-muted-foreground" />
                <span aria-hidden>{post.voteCount.toLocaleString(language)}</span>
                <span className="sr-only">{f("votes", { count: post.voteCount })}</span>
              </p>
            )}
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
              <Link href={at(postPath(post))} className="min-w-0 flex-1 basis-48 text-[0.9375rem] break-words hover:underline">
                {post.title}
              </Link>
              <VisibilityBadge visibility={post.visibility} />
              <StatusLabel status={post.status} />
            </div>
          </li>
        ))}
      </ul>
    );

  return (
    <div className="flex flex-col">
      <PortalPageHeader
        title={t("title")}
        // The address its emails go to (its SSO's): an SSO account's own is a placeholder, so none when the sign-on gave none.
        description={changelog.email && <span className="break-all">{t("signedInAs", { email: changelog.email })}</span>}
      />
      <div className="mt-5 flex flex-col gap-8 md:mt-8 md:grid md:grid-cols-[13rem_minmax(0,1fr)] md:gap-10 lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-12">
        <AccountSections
          sections={[
            { id: "profile", title: t("profile") },
            { id: "emails", title: t("emails") },
            ...(feedback
              ? [
                  { id: "posts" as const, title: t("yourPosts"), count: posts.length },
                  { id: "votes" as const, title: t("yourVotes"), count: votes.length },
                ]
              : []),
          ]}
        />
        <div className="flex min-w-0 flex-col gap-8 sm:gap-10">
          {/* The account's name, changed on the app: a portal's session can't change the account (server/auth/auth.ts). An account
              a project's single sign-on made can't sign in there; its name comes from that sign-in. Sign out at the row's end. */}
          {section(
            "profile",
            t("profile"),
            t("profileDescription"),
            <div className="flex items-center gap-3 rounded-xl bg-card px-4 py-3.5 shadow-card ring-1 ring-card-edge sm:gap-4 sm:px-5 sm:py-4">
              <PortalAvatar person={{ name: user.name, image: user.image }} className="size-10" />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm">
                <p className="text-[0.9375rem] font-medium break-words">{user.name}</p>
                {!sso && (
                  <a href={`${appUrl().origin}/app/account`} className="self-start text-primary underline underline-offset-4">
                    {t("changeName")}
                  </a>
                )}
              </div>
              <SignOutButton />
            </div>,
          )}
          {section(
            "emails",
            t("emails"),
            t("emailsDescription", { name: project.name }),
            !never || (never === "team" && changelogShown) ? (
              <EmailSettings
                projectSlug={slug}
                projectName={project.name}
                saved={saved}
                posts={!never}
                // A proven address, as audienceReach asks before emailing about posts (whyNot "unconfirmed" otherwise).
                canStop={changelog.proven}
                changelog={changelogShown}
                changelogWaiting={!changelog.canEmail}
                notice={
                  (never === "team" || !changelog.proven) && (
                    <div className="flex flex-col gap-1 text-sm text-muted-foreground">
                      {never === "team" && why.team}
                      {!changelog.proven && (
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <p>{t("confirmEmail")}</p>
                          <ResendVerificationButton email={user.email} callbackURL={at("/account")} />
                        </div>
                      )}
                    </div>
                  )
                }
              />
            ) : (
              <div className="rounded-xl bg-card px-4 py-3.5 text-sm text-muted-foreground shadow-card ring-1 ring-card-edge sm:px-5 sm:py-4">
                {why[never]}
                {/* The team's changelog switch is gone too: why. */}
                {never === "team" && blockedHere && why.blocked}
              </div>
            ),
          )}
          {feedback && section("posts", t("yourPosts"), null, list(posts, t("noPosts"), LightbulbIcon))}
          {feedback && section("votes", t("yourVotes"), null, list(votes, t("noVotes"), ChevronUpIcon))}
        </div>
      </div>
    </div>
  );
}

