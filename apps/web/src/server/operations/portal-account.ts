import { prisma } from "@tuti/db";
import { planIncludes } from "@tuti/shared";
import { z } from "zod";

import { canReadPortal, invitedReader } from "../auth/portal-readers";
import { currentPostViewer, mayRead } from "../portal-access";
import { firstBoardPath } from "../portal-home";
import { accountPosts, whyNotEmailedAboutPosts } from "../post-lists";
import { getSession } from "../session";
import { defineOperation } from "./define";
import { accountEmails } from "./email-preferences";

/** A page's own parts, by name, as it shows them: an internal read, in no spec and no MCP tool, so each is the page's type. */
const parts = (keys: string[]) => z.object(Object.fromEntries(keys.map((key) => [key, z.unknown()])));

/**
 * What the portal's sign-in and sign-up pages show anyone on its address (`access: "portal"`, before they may read it):
 * the project's name, whether the portal is private, the project's app's sign-in page where single sign-on sends people
 * there (`sso`; never its secret), whether the page stays for signing in by email anyway (`keepPage`), and for someone
 * signed in whom a private portal refuses, their own address and whether it's one the team added that isn't verified yet.
 */
export const getPortalSignIn = defineOperation({
  name: "portal.signIn",
  title: "Read the portal's sign-in page",
  summary: "What the portal's sign-in page shows: its name, whether it's private, where single sign-on sends people, and why a signed-in visitor is refused.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "portal",
  input: z.object({}),
  output: z.object({
    name: z.string(),
    private: z.boolean(),
    sso: z.string().nullable(),
    keepPage: z.boolean(),
    refused: z.string().nullable(),
    unverified: z.boolean(),
    signedIn: z.boolean(),
  }),
  run: async ({ projectId }) => {
    const [project, session] = await Promise.all([
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { name: true, plan: true, portalAccess: true, ssoSecret: true, ssoSignInUrl: true } }),
      getSession(),
    ]);
    const isPrivate = project.portalAccess === "PRIVATE";
    // Signed in with an account that may not read it (e.g. one made by signing up while it was public).
    const refused = isPrivate && session && !(await canReadPortal({ id: projectId }, session.user.id)) ? session.user.email : null;
    // A reader the team added, whose address isn't verified yet: an emailed sign-in link verifies it.
    const unverified = !!refused && (await invitedReader(projectId, session!.user.id)) === "unverified";
    const sso = project.ssoSecret && project.ssoSignInUrl ? project.ssoSignInUrl : null;
    // The page stays (rather than sending people to the app's sign-in) on a private portal with readers the team added by
    // email (who sign in by email), or whose plan no longer has private portals (the app's sign-in would send people back
    // here, round and round).
    const keepPage =
      !!sso &&
      isPrivate &&
      (!planIncludes(project.plan, "privatePortal") || !!(await prisma.portalReader.findFirst({ where: { projectId }, select: { id: true } })));
    return { name: project.name, private: isPrivate, sso, keepPage, refused, unverified, signedIn: !!session };
  },
});

/**
 * The portal's Account page for whoever's signed in on it (`user` null when no one is): their name and picture, the
 * address its emails go to, which of the project's emails they get (and why not, where they can't: a private portal they
 * may not read says so), and the posts they wrote and voted for that they may still see. Their own only, on the portal's
 * address (`access: "portal"`): never anyone's id, nor the changelog's unsubscribe token; their posts and votes, and
 * whether there are boards to browse, only while they may read the portal.
 */
export const getPortalAccount = defineOperation({
  name: "account.portal",
  title: "Read the portal's Account page",
  summary: "The signed-in reader's Account page on the portal: who they are, which emails they get, and their posts and votes there.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "portal",
  input: z.object({}),
  output: parts(["user", "name", "preferences", "changelog", "posts", "votes", "whyNot", "sso", "boards"]),
  run: async ({ projectId }) => {
    const session = await getSession();
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { name: true, slug: true } });
    if (!session) {
      return { user: null, name: project.name, preferences: null, changelog: null, posts: [], votes: [], whyNot: null, sso: false, boards: false };
    }
    const userId = session.user.id;
    const [{ preferences, changelog }, { posts, votes }, whyNot, sso, boards, readable] = await Promise.all([
      accountEmails(projectId, userId),
      // Only those they may still see (a post made private or the team's since isn't theirs to see). As the page is seen: a
      // team member previewing it signed out or as a reader sees what they would.
      currentPostViewer(projectId).then((viewer) => accountPosts(projectId, userId, viewer)),
      // Switches only for people the project's emails about posts may reach (once confirmed); the rest are told why not.
      whyNotEmailedAboutPosts(projectId, userId),
      prisma.ssoIdentity.findUnique({ where: { userId }, select: { id: true } }),
      // The boards to browse, as /feedback finds them: none (a changelog-only portal), no link to them.
      firstBoardPath(project.slug),
      mayRead(projectId),
    ]);
    const shown = (list: typeof posts) => list.map(({ number, title, status, voteCount, visibility, board }) => ({ number, title, status, voteCount, visibility, board }));
    return {
      user: { name: session.user.name, image: session.user.image ?? null, email: session.user.email },
      name: project.name,
      preferences,
      // Where the changelog stands at their address: never its subscriber's unsubscribe token.
      changelog: { email: changelog.email, reach: changelog.reach, proven: changelog.proven },
      // Their posts and votes only while they may read the portal: a private one that won't let them read it shows them
      // nothing of its posts, theirs included (its pages send them to sign in).
      posts: readable ? shown(posts) : [],
      votes: readable ? shown(votes) : [],
      whyNot,
      sso: !!sso,
      // Whether there are boards to browse ("Browse ideas"), not which: only to someone who may read the portal.
      boards: readable && boards !== null,
    };
  },
});
