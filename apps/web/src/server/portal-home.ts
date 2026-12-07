import { prisma } from "@tuti/db";

import { portalPathOn } from "@/lib/portal-products";
import { boardPath } from "@/lib/post-urls";
import { PORTAL_BOARDS } from "./post-visibility";

/**
 * Where the portal's home opens (Customize → Navigation → Home page): Feedback (its overview, or its one board), the roadmap, the changelog
 * or the docs (null: no such project, or every part's product off). Never an off product's part (docs/plan.md ST37): the
 * next part that's on.
 */
export async function portalHomePath(slug: string): Promise<string | null> {
  const project = await prisma.project.findUnique({ where: { slug }, select: { portalHome: true, productsOff: true } });
  if (!project) {
    return null;
  }
  const picked = project.portalHome === "DOCS" ? "/help" : `/${project.portalHome.toLowerCase()}`;
  if (project.portalHome !== "FEEDBACK" && portalPathOn(picked, project.productsOff)) {
    return picked;
  }
  // The boards' overview, or with one board that board; none on the portal (all the team's, or Feedback off): the changelog, else the next part that's on.
  const boards = project.productsOff.includes("FEEDBACK")
    ? []
    : await prisma.board.findMany({ where: { project: { slug }, ...PORTAL_BOARDS }, orderBy: { createdAt: "asc" }, take: 2, select: { slug: true } });
  if (boards.length > 0) {
    return boards.length > 1 ? "/feedback" : boardPath(boards[0]!);
  }
  return ["/changelog", "/help", "/roadmap"].find((path) => portalPathOn(path, project.productsOff)) ?? null;
}

/** The portal's first board ("Post this as feedback" from the docs opens it); a Team only board isn't on the portal, nor any while Feedback is off. */
export async function firstBoardPath(slug: string): Promise<string | null> {
  const board = await prisma.board.findFirst({
    where: { project: { slug, NOT: { productsOff: { has: "FEEDBACK" } } }, ...PORTAL_BOARDS },
    orderBy: { createdAt: "asc" },
    select: { slug: true },
  });
  return board && boardPath(board);
}
