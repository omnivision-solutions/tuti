import { PostStatus, prisma } from "@tuti/db";
import { emailBlocks, historySince, visibleConversations } from "@tuti/jobs";
import { z } from "zod";

import { firstLine } from "@/lib/format";
import { formatProperty, propertyHeadings, storedPropertyFormats } from "@/lib/property-formats";

import {
  conversationNumber,
  conversationPerson,
  CONVERSATION_STATUSES,
  findConversation,
  type InboxView,
  inInboxView,
  latestMessages,
  teamSubjects,
  toApiStatus,
} from "./conversations";
import { groupsOf } from "../groups-of";
import { conversationCompanyRecords } from "../inbox-companies";
import { defineOperation } from "./define";
import { STATUSES as POST_STATUSES, toApiStatus as toPostStatus } from "./read";
import { userAccounts, viewsOf } from "./users";

/** Of each, for conversations.person; beside a conversation in the Inbox, 20 (in lists that scroll); their own page lists them all (up to 500). */
const SHOWN = 5;
const INBOX_SHOWN = 20;

/**
 * One of the project's users with this address, as a hint for the team: someone writing signed out
 * may be them, or may only have typed their address, so it's never linked and the visitor sees
 * nothing of theirs. Someone from the project's app, else an account with that address verified
 * that has posted, voted or commented here (never just any account, which would tell the team who
 * has one). With someone from the project's app, their SSO identity: the team sees their properties and groups as
 * the hint's, so it can tell whether the visitor is them.
 */
async function maybeUser(projectId: string, email: string) {
  const sso = await prisma.ssoIdentity.findFirst({
    // Case-insensitive: emails older instances saved kept their capitals.
    where: { projectId, email: { equals: email, mode: "insensitive" } },
    orderBy: { updatedAt: "desc" },
    select: { externalId: true, email: true, properties: true, createdAt: true, updatedAt: true, user: { select: { name: true, image: true } } },
  });
  if (sso) {
    return { name: sso.user.name, id: sso.externalId as string | null, identity: sso };
  }
  const account = await prisma.user.findFirst({
    where: {
      email: { equals: email, mode: "insensitive" },
      emailVerified: true,
      ssoIdentity: null,
      OR: [{ posts: { some: { projectId } } }, { votes: { some: { projectId } } }, { comments: { some: { projectId } } }],
    },
    select: { name: true },
  });
  return account && { name: account.name, id: null, identity: null };
}

/**
 * For an account of Tuti's own (signed up with a password, or emailing from its address: inbound.ts userWithAddress), the
 * project's user with its address once it's verified (the oldest, when several share it): the same person, their app's
 * id, properties, companies and activity, as the Inbox list's companies and Users count them (conversationCompanyRecords,
 * accountsOf), a teammate's own account too. Never for an unverified address, which anyone can type. Its groups on the
 * card are every such user's, as workflows, spam rules and the portal count them (groupsOf).
 */
export async function appUserOf(projectId: string, userId: string) {
  const account = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, emailVerified: true, deletedAt: true, ssoIdentity: { select: { id: true } } } });
  if (!account?.emailVerified || account.deletedAt || account.ssoIdentity) {
    return null;
  }
  // Whatever the capitals (an older instance overlapping a deploy may write some, portal-access.ts), as groupsOf
  // matches it; but not by Prisma's insensitive equals alone, which is ILIKE, where an address's "_" or "%" matches anything.
  const address = account.email.toLowerCase();
  const identities = await prisma.ssoIdentity.findMany({
    where: { projectId, email: { equals: address, mode: "insensitive" } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { userId: true, externalId: true, email: true, properties: true, createdAt: true, updatedAt: true },
  });
  return identities.find((identity) => identity.email?.toLowerCase() === address) ?? null;
}

/**
 * Someone Tuti knows (their account; with `accounts`, every account that is them, theirs first, as Users counts them),
 * or only their address (verified or not), with the name its email came from.
 */
export type Person = { userId: string | null; email: string | null; name?: string | null; emailVerified: boolean; accounts?: string[] };

/**
 * What the person panel shows of someone (PersonPanel, and conversations.person for Tuti's app): who they are, their
 * properties and groups, posts and votes, and their other conversations. `besides`: the conversation it's beside, left
 * out of theirs. `all`: on their own page, all of each (up to 500), without the conversations' latest messages.
 */
async function personDetails(projectId: string, person: Person, { besides, all = false, shown = SHOWN }: { besides?: number; all?: boolean; shown?: number } = {}) {
  // ponytail: all of them up to 500 on their own page (the count says how many), pages of them if anyone has more.
  const take = all ? 500 : shown;
  const { userId, email } = person;
  const appUser = userId && !person.accounts ? await appUserOf(projectId, userId) : null;
  // Their app user (the account's own identity, else the one appUserOf matched), whose accounts are all them, as Users
  // counts them (userAccounts): whichever account they used here, it's their activity.
  const identity = appUser ?? (userId && !person.accounts ? await prisma.ssoIdentity.findUnique({ where: { userId }, select: { userId: true, email: true } }) : null);
  const accounts = userId ? (person.accounts ?? [...new Set([userId, ...(identity ? await userAccounts(identity) : [])])]) : [];
  // Their verified addresses: the one this came from, and their app user's.
  const addresses = [...new Set([...(email && person.emailVerified ? [email] : []), ...(identity?.email ? [identity.email.toLowerCase()] : [])])];
  // Theirs: with one of their accounts, or (known or not) started by email from their address, verified. Not spam, nor
  // past the plan's history. Nobody's with neither (an anonymous contact an import brought in): none is theirs.
  const theirs = {
    projectId,
    spam: false,
    AND: [visibleConversations(await historySince(projectId))],
    ...(besides !== undefined && { number: { not: besides } }),
    OR: [
      ...(accounts.length > 0 ? [{ userId: { in: accounts } }] : email ? [{ userId: null, email }] : []),
      ...(accounts.length > 0 && addresses.length > 0 ? [{ userId: null, emailVerified: true, email: { in: addresses } }] : []),
    ],
  };
  const [user, groups, others, otherCount, { propertyFormats }] = await Promise.all([
    userId
      ? prisma.user.findUnique({
          where: { id: userId },
          select: {
            name: true,
            email: true,
            emailVerified: true,
            image: true,
            deletedAt: true,
            ssoIdentity: { select: { externalId: true, email: true, properties: true, createdAt: true, updatedAt: true } },
          },
        })
      : null,
    prisma.readerGroup.findMany({ where: { projectId }, select: { key: true, name: true } }),
    prisma.conversation.findMany({
      where: theirs,
      orderBy: { lastMessageAt: "desc" },
      take,
      select: { id: true, number: true, subject: true, status: true, lastMessageAt: true },
    }),
    prisma.conversation.count({ where: theirs }),
    prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { propertyFormats: true } }),
  ]);
  const formats = storedPropertyFormats(propertyFormats);
  // In the team's language where Tuti translated them, as the Inbox's list says them (teamSubjects, teamText).
  const [latest, subjects] = await Promise.all([
    all ? new Map<string, { body: string; teamText: string | null }>() : latestMessages(others.map((c) => c.id)),
    teamSubjects(others),
  ]);
  const otherMessages = new Map([...latest].map(([id, m]) => [id, m.teamText ?? m.body]));
  const maybe = !userId && email ? await maybeUser(projectId, email) : null;
  const sso = user?.ssoIdentity ?? appUser;
  // Theirs, and (writing without an account) those of who they may be, kept apart: never shown as theirs.
  const [view = null, maybeView = null] = await Promise.all(
    [sso && user ? { ...sso, user: { name: user.name, image: user.image } } : null, maybe?.identity].map(async (identity) => (identity ? (await viewsOf(projectId, [identity]))[0]! : null)),
  );
  const [posts, postCount, votes, voteCount] = userId
    ? await Promise.all([
        prisma.post.findMany({
          where: { projectId, authorId: { in: accounts }, duplicateOfId: null },
          orderBy: { createdAt: "desc" },
          take,
          select: { number: true, title: true, status: true, voteCount: true },
        }),
        prisma.post.count({ where: { projectId, authorId: { in: accounts }, duplicateOfId: null } }),
        // Votes on others' posts: everyone votes for their own. Each post once (latest vote first), whichever of their accounts voted.
        prisma.vote.findMany({
          where: { projectId, userId: { in: accounts }, post: { authorId: { notIn: accounts }, duplicateOfId: null } },
          orderBy: { createdAt: "desc" },
          distinct: ["postId"],
          take,
          select: { post: { select: { number: true, title: true, status: true, voteCount: true } } },
        }),
        prisma.post.count({ where: { projectId, authorId: { notIn: accounts }, duplicateOfId: null, votes: { some: { userId: { in: accounts } } } } }),
      ])
    : [[], 0, [], 0];
  const groupNames = new Map(groups.map((g) => [g.key, g.name]));
  const headings = propertyHeadings(formats, [...Object.keys(view?.properties ?? {}), ...Object.keys(maybeView?.properties ?? {})]);
  const described = (of: typeof view) => ({
    properties: Object.entries(of?.properties ?? {}).map(([key, value]) => ({ key, label: headings.get(key)!, value, text: formatProperty(formats, key, value) })),
    groups: (of?.groups ?? []).map((key) => ({ key, name: groupNames.get(key) ?? key })),
  });
  const lookalike = maybe && { name: maybe.name, id: maybe.id, ...described(maybeView) };
  // A deleted user (users.delete) has only a placeholder address.
  const shownEmail = sso ? sso.email : user?.deletedAt ? null : (user?.email ?? email);
  const verified = sso ? true : user ? user.emailVerified : person.emailVerified;
  // On the project's block list (they marked its email as spam, or the address bounced for good): replies aren't emailed to it any more.
  const [blocked, companies, groupsByAddress] = await Promise.all([
    shownEmail ? emailBlocks(projectId, [shownEmail]).then((blocks) => blocks.get(shownEmail.toLowerCase()) ?? null) : null,
    // The companies they're at, as the Inbox list says (conversationCompanyRecords).
    conversationCompanyRecords(projectId, [{ id: "", userId: appUser?.userId ?? userId, email, emailVerified: person.emailVerified, user: user && { ...user, ssoIdentity: sso ?? null } }]),
    // A Tuti account's groups: every user's with its address, as workflows and the portal count them (groupsOf).
    appUser && userId ? groupsOf(prisma, projectId, userId) : null,
  ]);
  return {
    user,
    name: user?.name ?? person.name ?? null,
    view,
    ...described(view),
    ...(groupsByAddress && {
      groups: [...groupsByAddress]
        .filter(([, group]) => group.in)
        .map(([key, group]) => ({ key, name: group.name }))
        .sort((a, b) => (a.key < b.key ? -1 : 1)),
    }),
    shownEmail,
    verified,
    blocked: !!blocked,
    bounced: blocked === "bounce",
    companies: companies.get("") ?? [],
    lookalike,
    others: others.map((c) => ({ ...c, subject: subjects.get(c.id) ?? c.subject })),
    otherCount,
    otherMessages,
    posts,
    postCount,
    votes: votes.map((v) => v.post),
    voteCount,
  };
}

const postOutput = z.object({
  number: z.number().int().describe("The post's number").meta({ examples: [7] }),
  title: z.string().describe("Its title").meta({ examples: ["Export to CSV"] }),
  status: z.enum(POST_STATUSES).describe("Where it is on the roadmap").meta({ examples: ["planned"] }),
});

const propertyOutput = z.object({
  key: z.string().describe("The property's name, as your app sends it").meta({ examples: ["mrr"] }),
  label: z.string().describe("Its name as the team calls it (project.update's `propertyFormats`), else its key in words").meta({ examples: ["MRR"] }),
  value: z
    .union([z.string(), z.number(), z.boolean(), z.array(z.string())])
    .describe("Its value, as your app sent it")
    .meta({ examples: [1200] }),
  text: z.string().describe("Its value as the team formats it: numbers, money and dates, as Tuti's app shows it").meta({ examples: ["$1,200"] }),
});

const groupOutput = z.object({
  key: z.string().describe("The reader group's key").meta({ examples: ["enterprise"] }),
  name: z.string().describe("Its name").meta({ examples: ["Enterprise"] }),
});

export const getConversationPerson = defineOperation({
  name: "conversations.person",
  title: "Get who it's with",
  summary:
    "Get who a conversation is with, as the panel beside it in Tuti's app shows them: who they are, their properties and groups, their latest 5 posts, votes and other conversations, with how many of each.",
  method: "GET",
  path: "/conversations/{number}/person",
  scope: "read",
  access: "team",
  input: z.object({ number: conversationNumber }),
  output: z
    .object({
      id: z.string().nullable().describe("Their id in your app, when they came through SSO or the API, or wrote from the verified address of a Tuti account that one of your users also has (the oldest such user); null otherwise").meta({ examples: ["user-42"] }),
      name: z
        .string()
        .nullable()
        .describe("Their name; for someone known by email only, the name their email came from, once its address is verified. Null when there's none: show their email")
        .meta({ examples: ["Sam Lee"] }),
      email: z.string().nullable().describe("Their email address; null for a deleted user, or someone from your app who hasn't given one").meta({ examples: ["sam@example.com"] }),
      verified: z.boolean().describe("Whether the address is known to be theirs; else the app says it's not verified").meta({ examples: [true] }),
      account: z
        .boolean()
        .describe("Whether they have an account here (from your app, or the portal); false: known only by this address, and they have no posts or votes")
        .meta({ examples: [true] }),
      blocked: z
        .boolean()
        .describe("Replies aren't emailed to them any more: they marked your email as spam, or their address bounced for good (`bounced`)")
        .meta({ examples: [false] }),
      bounced: z.boolean().describe("Their address bounced for good (a mistyped one, say), so replies aren't emailed to it any more").meta({ examples: [false] }),
      maybe: z
        .object({
          name: z.string().describe("Their name").meta({ examples: ["Sam Lee"] }),
          id: z.string().nullable().describe("Their id in your app; null for a portal account").meta({ examples: ["user-42"] }),
          properties: z.array(propertyOutput).describe("Their properties, as `properties` gives them; empty for a portal account"),
          groups: z.array(groupOutput).describe("The reader groups they're in now"),
        })
        .nullable()
        .describe("Someone writing without an account: one of your users with this address, who they may be (not signed in, so never theirs to see)"),
      properties: z
        .array(propertyOutput)
        .describe("What your app tells Tuti about them (or about your user with their verified address, as `id`), in the order it's stored; empty for anyone else"),
      companies: z
        .array(
          z.object({
            name: z.string().describe("Its name, as your app gave it").meta({ examples: ["Acme"] }),
            domain: z.string().nullable().describe("Its domain, when your app gave one").meta({ examples: ["acme.com"] }),
          }),
        )
        .describe(
          "The companies they're at, as your app says (their companies, in the order they joined, or their `company` property until those are records; for someone known by a verified address, those of your user with it); empty when it says none",
        ),
      groups: z
        .array(groupOutput)
        .describe("The reader groups they're in now"),
      posts: z.array(postOutput).describe("Their latest 5 posts, newest first (merged ones left out)"),
      postCount: z.number().int().describe("How many posts they have").meta({ examples: [3] }),
      votes: z.array(postOutput).describe("The latest 5 posts they voted on, newest vote first; never their own"),
      voteCount: z.number().int().describe("How many others' posts they voted on").meta({ examples: [8] }),
      conversations: z
        .array(
          z.object({
            number: z.number().int().describe("The conversation's number").meta({ examples: [9] }),
            subject: z.string().describe("Its subject, in the team's language where Tuti translated the first message it was made from").meta({ examples: ["Invoices"] }),
            status: z.enum(CONVERSATION_STATUSES).describe("open, waiting or closed").meta({ examples: ["closed"] }),
            lastMessageAt: z.string().describe("When its latest message was written (ISO 8601)").meta({ examples: ["2026-11-18T09:30:00.000Z"] }),
            line: z.string().nullable().describe("Its latest message's first line (never a note), up to 140 characters, in the team's language where Tuti translated it").meta({ examples: ["Where do I find last month's invoice?"] }),
          }),
        )
        .describe("Their latest 5 other conversations, newest first: not this one, nor spam"),
      conversationCount: z.number().int().describe("How many other conversations they have").meta({ examples: [2] }),
    })
    .describe("Who the conversation is with"),
  run: async ({ projectId }, { number }) => {
    const conversation = await findConversation(projectId, number);
    const details = await personDetails(projectId, { ...conversation, name: conversationPerson(conversation).name }, { besides: number });
    const { user, view } = details;
    return {
      id: view?.id ?? null,
      name: details.name,
      email: details.shownEmail,
      verified: details.verified,
      account: !!user,
      blocked: details.blocked,
      bounced: details.bounced,
      maybe: details.lookalike,
      properties: details.properties,
      companies: details.companies,
      groups: details.groups,
      posts: details.posts.map((p) => ({ number: p.number, title: p.title, status: toPostStatus(p.status) })),
      postCount: details.postCount,
      votes: details.votes.map((p) => ({ number: p.number, title: p.title, status: toPostStatus(p.status) })),
      voteCount: details.voteCount,
      conversations: details.others.map((c) => ({
        number: c.number,
        subject: c.subject,
        status: toApiStatus(c.status),
        lastMessageAt: c.lastMessageAt,
        line: firstLine(details.otherMessages.get(c.id) ?? "") ?? null,
      })),
      conversationCount: details.otherCount,
    };
  },
});

/** Properties as the panel shows them: their text, without the value your app sent. */
const shown = (properties: { key: string; label: string; text: string }[]) => properties.map(({ key, label, text }) => ({ key, label, text }));

/**
 * What the person panel shows (PersonPanel), as plain data: personDetails with its properties formatted, its groups
 * named and each other conversation's latest line. `inbox`: beside a conversation in the Inbox, which of their other
 * conversations are in its list (the view, or a search's results) for the teammate looking: those open beside it there.
 * The Users page builds it here too until it reads through the router (T9b).
 */
export async function personPanel(
  projectId: string,
  person: Person,
  { besides, all = false, inbox }: { besides?: number; all?: boolean; inbox?: { userId: string; view: InboxView; q: string } } = {},
) {
  const details = await personDetails(projectId, person, { besides, all, ...(inbox && { shown: INBOX_SHOWN }) });
  const { user, view } = details;
  const inView = inbox ? await inInboxView(projectId, inbox.userId, inbox.view, details.others.map((c) => c.id), inbox.q) : new Set<number>();
  return {
    account: !!user,
    id: view?.id ?? null,
    name: details.name,
    email: details.shownEmail,
    verified: details.verified,
    blocked: details.blocked,
    bounced: details.bounced,
    maybe: details.lookalike && { ...details.lookalike, properties: shown(details.lookalike.properties) },
    properties: shown(details.properties),
    groups: details.groups,
    companies: details.companies,
    posts: details.posts,
    postCount: details.postCount,
    votes: details.votes,
    voteCount: details.voteCount,
    conversations: details.others.map((c) => ({
      number: c.number,
      subject: c.subject,
      status: c.status,
      lastMessageAt: c.lastMessageAt,
      line: firstLine(details.otherMessages.get(c.id) ?? "") ?? null,
      inView: inView.has(c.number),
    })),
    conversationCount: details.otherCount,
  };
}

export type PersonPanelData = Awaited<ReturnType<typeof personPanel>>;

const panelPost = z.object({ number: z.number().int(), title: z.string(), status: z.enum(Object.values(PostStatus) as [PostStatus, ...PostStatus[]]), voteCount: z.number().int() });

const panelProperty = z.object({ key: z.string(), label: z.string(), text: z.string() });

/** personPanel's output, for inbox.conversation's `person`. */
export const personPanelOutput = z.object({
  account: z.boolean(),
  id: z.string().nullable(),
  name: z.string().nullable(),
  email: z.string().nullable(),
  verified: z.boolean(),
  blocked: z.boolean(),
  bounced: z.boolean(),
  maybe: z
    .object({ name: z.string(), id: z.string().nullable(), properties: z.array(panelProperty), groups: z.array(z.object({ key: z.string(), name: z.string() })) })
    .nullable(),
  properties: z.array(panelProperty),
  groups: z.array(z.object({ key: z.string(), name: z.string() })),
  companies: z.array(z.object({ name: z.string(), domain: z.string().nullable() })),
  posts: z.array(panelPost),
  postCount: z.number().int(),
  votes: z.array(panelPost),
  voteCount: z.number().int(),
  conversations: z.array(
    z.object({ number: z.number().int(), subject: z.string(), status: z.enum(["OPEN", "WAITING", "CLOSED"]), lastMessageAt: z.string(), line: z.string().nullable(), inView: z.boolean() }),
  ),
  conversationCount: z.number().int(),
});
