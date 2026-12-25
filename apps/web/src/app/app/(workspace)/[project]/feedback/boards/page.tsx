import type { Metadata } from "next";
import { ArrowUpRightIcon } from "lucide-react";
import Link from "@/components/link";

import { VisibilityBadge } from "@/components/visibility-badge";
import { feedbackMenu } from "@/components/feedback-menu";
import { Pane, PaneBody, PaneHeader, PaneLayout } from "@/components/pane";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { plural } from "@/lib/autopilot-words";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Boards" };

/**
 * Feedback → Boards: the portal's boards, each opening its posts; they're managed in Settings → Feedback › Boards & tags,
 * which "Manage boards" opens (owners and admins).
 */
export default async function BoardsPage(props: PageProps<"/app/[project]/feedback/boards">) {
  const { project: slug } = await props.params;
  const caller = await serverCaller();
  // The team's (others get a 404); `admin`: whether Settings is theirs to open.
  const [{ admin: isAdmin, portal, boards }, menu] = await Promise.all([caller.boards.page({ project: slug }), feedbackMenu({ project: { slug } })]);
  const project = { slug };

  return (
    <PaneLayout>
      {menu}
      <Pane aria-label="Boards">
      <PaneHeader
        title="Boards"
        actions={
          isAdmin && (
            <Link href={`/app/${slug}/settings/boards-tags#boards`} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Manage boards
            </Link>
          )
        }
      />
      <PaneBody className="flex flex-col gap-4 p-3 @min-[48rem]/app:p-5">

      {/* A card a board: its name and who sees it, its description, and its counts and where it is on the portal. */}
      <ul aria-label="Boards" className="grid gap-4 md:grid-cols-2">
        {boards.map((board) => (
          <li key={board.id} className="min-w-0">
            {/* The whole card opens its posts (its name's link stretched over it); its portal link sits above that. */}
            <Card className="relative h-full gap-4 transition-shadow hover:shadow-sm">
              <CardContent className="flex flex-1 flex-col gap-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <h2 className="min-w-0 text-[1.0625rem] font-semibold break-words">
                    <Link href={`/app/${project.slug}/feedback?board=${board.slug}&status=all`} className="after:absolute after:inset-0 hover:underline">
                      {board.name}
                    </Link>
                  </h2>
                  {board.off ? (
                    <Badge variant="outline" className="text-muted-foreground">
                      Off
                    </Badge>
                  ) : board.postVisibility === "PUBLIC" ? (
                    <Badge variant="outline" className="text-muted-foreground">
                      Public
                    </Badge>
                  ) : (
                    <VisibilityBadge visibility={board.postVisibility} of="board" />
                  )}
                </div>
                {/* What Off means, in words everyone sees (not a hover). */}
                {board.off && <p className="text-sm text-muted-foreground">Not on the portal: only the team sees it and its posts.</p>}
                {board.description && <p className="text-sm break-words text-muted-foreground">{board.description}</p>}
                {/* Its counts and where it is on the portal (whether it's on it, its badge says): one line, the address under the counts on phones. */}
                <p className="flex min-w-0 flex-col items-start gap-1 text-sm text-muted-foreground sm:flex-row sm:items-center sm:gap-0">
                  <span className="shrink-0 tabular-nums">
                    {plural(board.posts, "post")} · {board.open} open
                  </span>
                  <span aria-hidden className="hidden px-1.5 sm:inline">
                    ·
                  </span>
                  <a href={`${portal}/feedback/${board.slug}`} target="_blank" rel="noreferrer" className="relative inline-flex max-w-full min-w-0 items-center gap-1 hover:text-foreground hover:underline">
                    <span className="truncate">/feedback/{board.slug}</span>
                    <ArrowUpRightIcon aria-hidden className="size-3.5 shrink-0" />
                  </a>
                </p>
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
      </PaneBody>
      </Pane>
    </PaneLayout>
  );
}
