import { Prisma, prisma } from "@tuti/db";
import { applyPlanLicense, giveFreeCreditsIn, grantLicenseCredits } from "@tuti/jobs";
import { log } from "@tuti/shared";
import { DISPOSABLE_REFUSED, refusesProjects } from "@tuti/shared/disposable-emails";
import { z } from "zod";

import { appPortalMount, isAppPortalOwner } from "@/lib/app-portal";
import { isReservedSlug, SLUG_PATTERN } from "@/lib/project-slugs";

import { addSampleContent as addSample, hasSampleContent, removeSampleContent as removeSample } from "../sample-content";
import { startTrial } from "../trials";
import { type Actor, defineOperation, OperationError } from "./define";
import { person } from "./team";

/**
 * Internal: "Create project" (`access: "account"`, someone signed in to the app): the project, with its owner and its
 * first board, and its plan: an idle license on the account, else a trial. Its slug, to open its first run's setup.
 */
export const createProject = defineOperation({
  name: "projects.create",
  title: "Create a project",
  summary: "A new project, owned by the signed-in account: its slug.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "account",
  errors: [409],
  input: z.object({
    name: z.string().trim().min(2).max(60),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(SLUG_PATTERN, "Use lowercase letters, numbers and single dashes")
      .min(2)
      .max(40),
  }),
  output: z.object({ project: z.string() }),
  run: async ({ actor }, { name, slug }) => {
    const userId = (actor as Extract<Actor, { kind: "user" }>).userId;
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, emailVerified: true } });
    // Reserved slugs aren't for projects, and Tuti's own portal's (ownPortal.project, reserved or not) is only for its
    // owner (ownPortal.owner, a verified address): nobody else can take it first. Only where it can be served (not one
    // of the app's own paths, see appPortalMount).
    const ownPortal = appPortalMount()?.slug === slug;
    if ((isReservedSlug(slug) || ownPortal) && !(ownPortal && isAppPortalOwner(user))) {
      throw new OperationError(409, "reserved", "That URL is reserved", "slug");
    }
    // Here, not at sign-up: one account is a portal reader's, a teammate's and a project owner's alike, however it was made.
    if (await refusesProjects(user.email)) {
      throw new OperationError(409, "disposable_address", DISPOSABLE_REFUSED);
    }
    let licensed: string | undefined;
    try {
      await prisma.$transaction(async (tx) => {
        const { id } = await tx.project.create({
          data: {
            name,
            slug,
            team: { create: { userId, role: "OWNER" } },
            boards: { create: { slug: "feature-requests", name: "Feature requests" } },
          },
          select: { id: true },
        });
        // Its free credits (credits.free), from the start: emails past the included ones, and the AI, spend them.
        await giveFreeCreditsIn(tx, id);
        // A license on the account with no project it could go on (what Licenses' "Create a project" is for: redeemed
        // before there was one) goes on this one, in place of a trial. One unassigned while there's a project to move it
        // to stays put. Locked, so assigning it elsewhere meanwhile waits and then finds it taken.
        const [idle] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM plan_license WHERE "userId" = ${userId} AND "projectId" IS NULL AND "revokedAt" IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM team_member tm WHERE tm."userId" = ${userId} AND tm.role IN ('OWNER', 'ADMIN') AND tm."projectId" <> ${id}
                AND NOT EXISTS (SELECT 1 FROM plan_license other WHERE other."projectId" = tm."projectId"))
          ORDER BY "claimedAt", id LIMIT 1 FOR UPDATE`;
        if (idle) {
          licensed = idle.id;
          await tx.planLicense.update({ where: { id: idle.id }, data: { projectId: id, assignedAt: new Date() } });
          await applyPlanLicense(tx, idle.id);
        } else {
          await startTrial(tx, id, userId);
        }
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new OperationError(409, "taken", "That URL is already taken", "slug");
      }
      throw error;
    }
    if (licensed) {
      await grantLicenseCredits(licensed);
    }
    return { project: slug };
  },
});

/** Internal: whether the project has sample content: the first run's "What will you use?" offers it once. */
export const getSampleContent = defineOperation({
  name: "sampleContent.get",
  title: "Get the sample content",
  summary: "Whether the project has sample content.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "admin",
  input: z.object({}),
  output: z.object({ present: z.boolean() }),
  run: async ({ projectId }) => ({ present: await hasSampleContent(projectId) }),
});

/** Internal: sample content to try things with, for the products that are on (server/sample-content.ts): its first run, and Home. */
export const addSampleContent = defineOperation({
  name: "sampleContent.add",
  title: "Add sample content",
  summary: "Sample posts, articles and changelog entries to try things with, marked as samples.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  errors: [502],
  input: z.object({}),
  output: z.object({}),
  run: async ({ actor, projectId }) => {
    const userId = person(actor, "adds sample content");
    try {
      await addSample(projectId, userId);
    } catch (error) {
      log.error("Adding sample content failed", { error, projectId });
      throw new OperationError(502, "failed", "Couldn't add the sample content. Try again.");
    }
    return {};
  },
});

/** Internal: removes exactly the sample content, in one click. */
export const removeSampleContent = defineOperation({
  name: "sampleContent.remove",
  title: "Remove sample content",
  summary: "Removes the project's sample content, and nothing else.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  errors: [502],
  input: z.object({}),
  output: z.object({}),
  run: async ({ actor, projectId }) => {
    person(actor, "removes sample content");
    try {
      await removeSample(projectId);
    } catch (error) {
      log.error("Removing sample content failed", { error, projectId });
      throw new OperationError(502, "failed", "Couldn't remove the sample content. Try again.");
    }
    return {};
  },
});
