import Link from "next/link";

import { CheckLinksButton } from "@/components/check-links";
import { ItemList, ItemRow } from "@/components/item-list";
import { Pane, PaneBody, PaneHeader } from "@/components/pane";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { timeAgo } from "@/lib/format";
import { redirectLink } from "@/lib/redirect-link";
import { isAdminRole } from "@/lib/roles";
import { serverCaller } from "@/server/trpc/server";

/** When a check ended, to the second, for the live region: the server's, without the reader's time zone, so UTC and said. */
const checkedAtTime = new Intl.DateTimeFormat("en-GB", { timeStyle: "medium", timeZone: "UTC" });

export const metadata = { title: "Broken links · Reporting" };

/** What came back for a link, in a few words: a docs page of the portal's own no reader finds, or another site's answer. */
const outcome = (link: { kind: "internal" | "external"; status: number | null }) =>
  link.kind === "internal" ? "Missing page" : link.status === null ? "No answer" : link.status === 404 ? "Not found" : link.status === 410 ? "Gone" : `Error ${link.status}`;

/**
 * Reporting → Help center → Broken links (docs.brokenLinks): links in published articles that lead nowhere, as the latest check found them,
 * each opening its article; a missing docs page, Settings → Domain's redirects too (owners and admins). No plan gate and no range.
 */
export default async function ReportingBrokenLinksPage(props: PageProps<"/app/[project]/reporting/broken-links">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  const [{ checkedAt, checking, links }, { role }] = await Promise.all([trpc.docs.brokenLinks({ project: slug }), trpc.project.shell({ project: slug })]);
  const admin = isAdminRole(role);
  const title = links.length > 0 ? `${links.length} broken ${links.length === 1 ? "link" : "links"}` : checkedAt ? "No broken links" : "Not checked yet";
  return (
    <Pane aria-label="Broken links">
      <PaneHeader title="Broken links" actions={<CheckLinksButton projectSlug={slug} checking={checking} />} />
      <PaneBody className="p-4 @min-[48rem]/app:px-6 @min-[48rem]/app:py-6">
        <div className="mx-auto flex max-w-5xl flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle>{title}</CardTitle>
              {/* In the page from the start, so a check starting ("Checking…") and ending (what it found, and when: each check's end
                  changes it, even with the same result) are read out; a refresh that changes neither says nothing. */}
              <p role="status" className={checking ? "text-sm text-muted-foreground" : "sr-only"}>
                {checking ? "Checking…" : checkedAt && `${title}. Checked at ${checkedAtTime.format(new Date(checkedAt))} UTC`}
              </p>
              {!checking && checkedAt && <p className="text-sm text-muted-foreground">Checked {timeAgo(new Date(checkedAt))}</p>}
            </CardHeader>
            {links.length > 0 && (
              <CardContent>
                <ItemList aria-label="Broken links">
                  {links.map((link) => (
                    <ItemRow
                      key={`${link.article.slug} ${link.url}`}
                      wideActions
                      title={<span className="break-all">{link.url}</span>}
                      meta={`${outcome(link)} · in “${link.article.title}”`}
                      actions={
                        <>
                          <Link
                            href={`/app/${slug}/docs/${link.article.slug}`}
                            aria-label={`Edit article “${link.article.title}”`}
                            className={buttonVariants({ variant: "ghost", size: "sm" })}
                          >
                            Edit article
                          </Link>
                          {/* The old address as the portal sees it: a missing docs page is always <portal address>/docs/<slug>
                              (on a team's site too, under its path), so its last segment is the slug. */}
                          {admin && link.kind === "internal" && (
                            <Link href={redirectLink(slug, `/docs/${new URL(link.url).pathname.split("/").pop()}`)} aria-label={`Add redirect for ${link.url}`} className={buttonVariants({ variant: "ghost", size: "sm" })}>
                              Add redirect
                            </Link>
                          )}
                        </>
                      }
                    />
                  ))}
                </ItemList>
              </CardContent>
            )}
          </Card>
        </div>
      </PaneBody>
    </Pane>
  );
}
