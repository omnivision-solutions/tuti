import Link from "@/components/link";

import { DismissGapButton } from "@/components/docs";
import { ItemList, ItemRow } from "@/components/item-list";
import { ReportPane } from "@/components/reports";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { timeAgo } from "@/lib/format";
import { reportingPage } from "@/lib/reporting-page";

export const metadata = { title: "Unanswered questions · Reporting" };

/** Why a question's latest "I don't know" happened, when it's an exception (no matching article is the usual one, so it has no badge). */
const CAUSES: Record<string, string> = {
  no_valid_citation: "AI found no answer",
  source_unpublished: "Source unavailable",
  off_limits: "Off-limits",
};

/** Reporting → AI support → Unanswered questions: what the AI couldn't answer or answered unhelpfully, grouped: topics to write about. */
export default async function ReportingUnansweredPage(props: PageProps<"/app/[project]/reporting/unanswered">) {
  const [{ project: slug }, { range: given }] = await Promise.all([props.params, props.searchParams]);
  const { read: reports, range, locked, upgrade } = await reportingPage(slug, "gaps", given);
  const gaps = reports.gaps!;
  return (
    <ReportPane title="Unanswered questions" range={range} locked={locked} upgrade={upgrade}>
      <Card>
        <CardHeader>
          <CardTitle>Topics to write about</CardTitle>
        </CardHeader>
        <CardContent>
          {gaps.length === 0 ? (
            <p className="text-sm text-muted-foreground">No unanswered questions in this range (dismissed ones are hidden).</p>
          ) : (
            <ItemList aria-label="Unanswered questions">
              {gaps.map((gap) => (
                <ItemRow
                  key={gap.question}
                  wideActions
                  title={gap.question}
                  badges={
                    <>
                      {gap.cause && CAUSES[gap.cause] && <Badge variant="secondary">{CAUSES[gap.cause]}</Badge>}
                      {/* Someone asked for a person: the team has it. */}
                      {gap.escalated > 0 && <Badge variant="soft">Passed to your team</Badge>}
                    </>
                  }
                  meta={
                    <>
                      {[gap.noAnswer > 0 && `${gap.noAnswer} unanswered`, gap.notHelpful > 0 && `${gap.notHelpful} not helpful`, timeAgo(new Date(gap.lastAsked))]
                        .filter(Boolean)
                        .join(" · ")}
                      {/* A follow-up, after the question it followed. */}
                      {gap.follows && <p className="mt-1 break-words">Asked after “{gap.follows}”</p>}
                      {gap.answer && (
                        <p className="mt-1 break-words whitespace-pre-line">
                          {gap.article ? `Answer, from “${gap.article.title}”` : "Answer"}: {gap.answer}
                        </p>
                      )}
                    </>
                  }
                  actions={
                    <>
                      {/* An unhelpful answer from an article: that article is the one to improve. */}
                      {gap.article ? (
                        <Link
                          href={`/app/${slug}/help-center/${gap.article.slug}`}
                          aria-label={`Improve the article “${gap.article.title}”`}
                          className={buttonVariants({ variant: "ghost", size: "sm" })}
                        >
                          Improve the article
                        </Link>
                      ) : (
                        <Link
                          href={`/app/${slug}/help-center/new?${new URLSearchParams({ title: gap.question })}`}
                          aria-label={`Write an article about “${gap.question}”`}
                          className={buttonVariants({ variant: "ghost", size: "sm" })}
                        >
                          Write an article
                        </Link>
                      )}
                      <DismissGapButton projectSlug={slug} question={gap.question} />
                    </>
                  }
                />
              ))}
            </ItemList>
          )}
        </CardContent>
      </Card>
    </ReportPane>
  );
}
