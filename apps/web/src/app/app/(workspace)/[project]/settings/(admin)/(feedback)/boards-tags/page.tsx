import type { Metadata } from "next";
import { boardLimit, planDisplay, roomierPlan } from "@tuti/shared";
import Link from "@/components/link";

import { BoardMenu, BoardOnButton, EditBoardDialog, NewBoardDialog } from "@/components/boards";
import { SettingsCard, SettingsPane } from "@/components/settings-card";
import { TagSettings } from "@/components/tag-settings";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { VisibilityBadge } from "@/components/visibility-badge";
import { plural } from "@/lib/format";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Boards & tags · Feedback · Settings" };

/**
 * Settings → Feedback › Boards & tags: the portal's boards (New board, and each one's Edit, Turn on or off and Delete),
 * then the tags the team sorts posts by. Feedback → Boards shows the boards to the whole team and links here.
 */
export default async function BoardsTagsSettingsPage(props: PageProps<"/app/[project]/settings/boards-tags">) {
  const { project: slug } = await props.params;
  const trpc = await serverCaller();
  // Owners and admins only (settings.access): anyone else gets a 404 (boards.page and tags.list alone are the whole team's).
  const [, { boards, plan }, { tags }] = await Promise.all([trpc.settings.access({ project: slug }), trpc.boards.page({ project: slug }), trpc.tags.list({ project: slug })]);

  // A project past its plan's limit (after a downgrade, or an import's boards, brought off) keeps its boards; it just
  // can't add more. One that's off turns on while there's room for one more that's on.
  const limit = boardLimit(plan);
  const roomier = roomierPlan(plan, boardLimit);
  const on = boards.filter((board) => !board.off).length;
  const full = limit !== null && boards.length >= limit;
  const room = limit === null || on < limit;
  const someOff = boards.some((board) => board.off);

  return (
    <SettingsPane title="Boards & tags" description="The boards people post on, and the tags your team sorts posts by.">
      {/* #boards starts at the plan's notice: the way here from Feedback → Boards shows it. */}
      <div id="boards" className="flex flex-col gap-8">
        {full && (
          <Alert>
            <AlertDescription>
              <p>
                Projects on the {planDisplay(plan).name} plan have up to {limit} feedback boards.
                {roomier && (
                  <>
                    {" "}
                    <Link href={`/app/${slug}/settings/billing`} className="underline underline-offset-4">
                      Upgrade to {roomier.name}
                    </Link>{" "}
                    {someOff && !room ? "to add more, or to turn on the boards that are off." : "to add more."}
                  </>
                )}
              </p>
            </AlertDescription>
          </Alert>
        )}
        <SettingsCard title="Boards" count={boards.length} action={!full && <NewBoardDialog projectSlug={slug} />}>
          <ul aria-label="Boards" className="flex flex-col divide-y">
            {boards.map((board) => (
              <li key={board.id} className="flex items-center gap-3 px-4 py-3 @min-[34rem]/settings:px-5">
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="min-w-0 font-medium break-words">{board.name}</span>
                    {board.off ? (
                      <Badge variant="outline" className="text-muted-foreground">
                        Off
                      </Badge>
                    ) : (
                      <VisibilityBadge visibility={board.postVisibility} of="board" />
                    )}
                  </span>
                  <span className="truncate text-sm text-muted-foreground">
                    {plural(board.posts, "post")} · /feedback/{board.slug}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <EditBoardDialog projectSlug={slug} board={board} translations={board.translations ?? undefined} />
                  {board.off && <BoardOnButton projectSlug={slug} boardId={board.id} name={board.name} off teamOnly={board.postVisibility === "TEAM"} stuck={limit !== null && on > limit} />}
                  <BoardMenu
                    projectSlug={slug}
                    boardId={board.id}
                    name={board.name}
                    off={board.off}
                    teamOnly={board.postVisibility === "TEAM"}
                    stuck={limit !== null && on > limit}
                    deletable={board.posts + board.held === 0 && boards.length > 1}
                  />
                </div>
              </li>
            ))}
          </ul>
        </SettingsCard>
      </div>
      <TagSettings projectSlug={slug} tags={tags} />
    </SettingsPane>
  );
}
