import { imageKey, imageWidths } from "@tuti/content";
import { prisma } from "@tuti/db";
import { savedPicture } from "@tuti/shared/media-links";
import { z } from "zod";

import { portalAddress } from "../custom-domains";
import { listMyProjects } from "../membership";
import { lastingImage } from "../media-urls";
import { type Actor, defineOperation, OperationError } from "./define";
import { PRODUCTS } from "./products";

/**
 * The account's own (`access: "account"`): acting in no project, for someone signed in to the app.
 */

const userOf = (actor: Actor) => (actor as Extract<Actor, { kind: "user" }>).userId;

/**
 * Internal: who's signed in to the app, as Account shows them: their name, address and photo, how they hear from
 * Autopilot, and how they sign in (`providers`: "credential" for a password, else Google's or GitHub's id). A page that
 * only asks whether someone's signed in reads it too.
 */
export const getAccount = defineOperation({
  name: "account.get",
  title: "Get your account",
  summary: "The signed-in person's name, email, photo, Code changes emails choice and sign-in methods.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "account",
  input: z.object({}),
  output: z.object({
    name: z.string(),
    email: z.string(),
    image: z.string().nullable(),
    imageId: z.string().nullable(),
    autopilotEmails: z.enum(["AS_THEY_HAPPEN", "DIGEST", "OFF"]),
    autopilotTimeZone: z.string().nullable(),
    providers: z.array(z.string()),
  }),
  run: async ({ actor }) => {
    const { accounts, ...user } = await prisma.user.findUniqueOrThrow({
      where: { id: userOf(actor) },
      select: { name: true, email: true, image: true, imageId: true, autopilotEmails: true, autopilotTimeZone: true, accounts: { select: { providerId: true } } },
    });
    return { ...user, providers: accounts.map((account) => account.providerId) };
  },
});

export const listAccountProjects = defineOperation({
  name: "account.projects",
  title: "List your projects",
  summary: "The projects the signed-in person is on, with their role, open conversations and whether they hear of new ones in each (an app's project switcher, Account's notifications).",
  method: "GET",
  internal: true,
  scope: "read",
  access: "account",
  input: z.object({}),
  output: z.object({
    projects: z.array(
      z.object({
        slug: z.string(),
        name: z.string(),
        role: z.enum(["OWNER", "ADMIN", "MEMBER"]),
        openConversations: z.number().int(),
        // "Email me new conversations" (inbox.newConversationEmails): by email and push, while nobody's assigned; null while
        // the project's Inbox is off.
        emailNewConversations: z.boolean().nullable(),
      }),
    ),
  }),
  run: async ({ actor }) => {
    const projects = await listMyProjects(actor.kind === "user" ? actor.userId : "");
    return { projects: projects.map(({ slug, name, role, openConversations, emailNewConversations }) => ({ slug, name, role, openConversations, emailNewConversations })) };
  },
});


/** A time zone this server knows (Intl's), as the browser reported it. */
const knownZone = (zone: string) => {
  try {
    return Boolean(new Intl.DateTimeFormat("en", { timeZone: zone }));
  } catch {
    return false;
  }
};

/**
 * Account's avatar: the signed-in person's processed upload (a lasting link to its smallest size, so it shows
 * on every portal and in emails), or none (`null`, back to their initials).
 * ponytail: the upload belongs to the project it was made in, so leaving its team (release-media clears the photo)
 * or deleting the project takes the photo with it, and initials show again; keep avatars apart from projects if that bites.
 */
export const setAvatar = defineOperation({
  name: "account.setAvatar",
  title: "Set your photo",
  summary: "The signed-in person's photo: one of their processed uploads, or none (their initials).",
  method: "POST",
  internal: true,
  scope: "write",
  access: "account",
  errors: [404],
  input: z.object({ media: z.string().max(100).nullable() }),
  output: z.object({}),
  run: async ({ actor }, { media: mediaId }) => {
    const userId = userOf(actor);
    if (mediaId === null) {
      await prisma.user.update({ where: { id: userId }, data: { image: null, imageId: null } });
      return {};
    }
    const media = await prisma.media.findFirst({
      // An upload in a project they're on the team of: a reader's uploads stay their posts' and comments'.
      where: { id: mediaId, uploaderId: userId, status: "READY", project: { team: { some: { userId } } } },
      select: { id: true, status: true, width: true, height: true },
    });
    const image = lastingImage(media);
    if (!image) {
      throw new OperationError(404, "not_found", "Upload not found", "media");
    }
    await prisma.$transaction([
      prisma.media.update({ where: { id: image.id }, data: { attachedAt: new Date() } }),
      // Its stored file, not a link: the link is made when it's read (@tuti/db), so it follows APP_URL and the route.
      prisma.user.update({ where: { id: userId }, data: { image: savedPicture(imageKey(image.id, imageWidths(image.width)[0]!)), imageId: image.id } }),
    ]);
    return {};
  },
});

/**
 * Account → Code changes' email: as each change is analysed, a daily digest (in the morning of `timeZone`,
 * the one their browser reports), or off (owners still hear what goes out by itself).
 */
export const setAutopilotEmails = defineOperation({
  name: "account.setAutopilotEmails",
  title: "Choose Code changes' emails",
  summary: "When the signed-in person hears from Code changes: as changes are analysed, a daily digest in their time zone, or off.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "account",
  input: z
    .object({
      choice: z.enum(["AS_THEY_HAPPEN", "DIGEST", "OFF"], { error: "Pick when you hear from Code changes" }),
      timeZone: z.string().max(100, "Your browser didn't say which time zone you're in").optional(),
    })
    .refine(({ choice, timeZone }) => choice !== "DIGEST" || (timeZone !== undefined && knownZone(timeZone)), {
      error: "Your browser didn't say which time zone you're in",
      path: ["timeZone"],
    }),
  output: z.object({}),
  run: async ({ actor }, { choice, timeZone }) => {
    await prisma.user.update({ where: { id: userOf(actor) }, data: { autopilotEmails: choice, ...(choice === "DIGEST" && { autopilotTimeZone: timeZone }) } });
    return {};
  },
});

/**
 * Internal: every /app page's shell: who's signed in (for the sidebar's account menu, with Licenses when they hold one),
 * and the projects they're on, each with its portal's address, its mark, where work waits and the products it has off (their
 * sidebar sections go).
 */
export const getAccountShell = defineOperation({
  name: "account.shell",
  title: "Get the app's shell",
  summary: "The signed-in person, and the projects they're on with their portal addresses and waiting work, for the app's sidebar.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "account",
  input: z.object({}),
  output: z.object({
    user: z.object({ name: z.string(), email: z.string(), image: z.string().nullable(), licenses: z.boolean() }),
    projects: z.array(
      z.object({
        slug: z.string(),
        name: z.string(),
        role: z.enum(["OWNER", "ADMIN", "MEMBER"]),
        portalUrl: z.string(),
        logo: z.string().nullable(),
        logoDark: z.string().nullable(),
        openConversations: z.number().int(),
        toTriage: z.number().int(),
        changesWaiting: z.number().int(),
        productsOff: z.array(z.enum(PRODUCTS)),
      }),
    ),
  }),
  run: async ({ actor }) => {
    const userId = userOf(actor);
    const [user, licenses, projects] = await Promise.all([
      prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, email: true, image: true } }),
      prisma.planLicense.count({ where: { userId } }),
      listMyProjects(userId),
    ]);
    return {
      user: { ...user, licenses: licenses > 0 },
      // Without Account's own (emailNewConversations, account.projects'): the shell's output is strict.
      projects: await Promise.all(projects.map(async ({ emailNewConversations, ...project }) => (void emailNewConversations, { ...project, portalUrl: await portalAddress(project.slug) }))),
    };
  },
});
