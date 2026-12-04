import { CopyIcon, LayoutListIcon, LightbulbIcon, MapIcon, Settings2Icon } from "lucide-react";

import { NewBoardDialog } from "@/components/boards";
import { SectionGroup, SectionLink, SectionPane } from "@/components/pane";
import { serverCaller } from "@/server/trpc/server";

/**
 * Feedback's section pane, beside its list, the Roadmap, Boards and a post: its views, its boards (each one's posts;
 * a + for a new one, owners and admins with room on their plan) and Possible duplicates, with counts across every
 * board; the statuses are the list's pills, not here. On the list, `view` (its tab: "all", "open", a status's,
 * "duplicates", "held": Awaiting approval, its pill alone) and `board` say which link is open, as the list reads its address; elsewhere the address does.
 * Not a component: a page awaits it in a `Promise.all` with its own queries (one failing, the rest handled) and puts
 * what it gives in what it returns, so the page renders whole, with nothing left to suspend (as tests render it).
 */
export async function feedbackMenu({
  project,
  view,
  board,
  counts: given,
  className,
}: {
  project: { slug: string };
  view?: string;
  board?: string;
  /** The list's own counts, when they're across every board (none filtered): not asked for again. */
  counts?: { all: number; duplicates: number };
  className?: string;
}) {
  // On the list: Possible duplicates' link for it, else All posts' or the board's for any status tab (the pills say which).
  const open = (link: string) => (view === undefined ? undefined : view === "duplicates" || view === "held" ? link === view : link === (board ? `board:${board}` : "all"));
  // A status's tab isn't All posts' or the board's own page (the pill is): their link marks the section, not the page.
  const currentIs = view === "all" || view === "duplicates" || view === "held" ? "page" : "true";
  const base = `/app/${project.slug}/feedback`;
  const menu = await (await serverCaller()).feedback.menu({ project: project.slug, counts: !given });
  const counts = given ?? menu.counts!;
  const { boards, canAdd } = menu;
  return (
    <SectionPane title="Feedback" className={className}>
      <SectionGroup>
        <SectionLink href={`${base}?status=all`} icon={<LightbulbIcon />} count={counts.all} active={open("all")} currentIs={currentIs}>
          All posts
        </SectionLink>
        <SectionLink href={`${base}/roadmap`} icon={<MapIcon />} active={view === undefined ? undefined : false}>
          Roadmap
        </SectionLink>
      </SectionGroup>
      <SectionGroup label="Boards" action={canAdd && <NewBoardDialog projectSlug={project.slug} icon />}>
        {boards.map((board) => (
          <SectionLink key={board.slug} href={`${base}?board=${board.slug}&status=all`} icon={<LayoutListIcon />} count={board.posts} active={open(`board:${board.slug}`)} currentIs={currentIs}>
            {board.name}
          </SectionLink>
        ))}
        <SectionLink href={`${base}/boards`} icon={<Settings2Icon />} active={view === undefined ? undefined : false}>
          Manage boards
        </SectionLink>
      </SectionGroup>
      {/* While there are some, or it's open (as the list's pills). */}
      {(counts.duplicates > 0 || view === "duplicates") && (
        <SectionGroup label="Smart views">
          <SectionLink href={`${base}?show=duplicates`} icon={<CopyIcon />} count={counts.duplicates} active={open("duplicates")}>
            Possible duplicates
          </SectionLink>
        </SectionGroup>
      )}
    </SectionPane>
  );
}
