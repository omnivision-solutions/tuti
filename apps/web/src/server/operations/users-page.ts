import { PostStatus, Prisma, prisma } from "@tuti/db";
import { historySince, projectEmailWaits, visibleConversationsSql } from "@tuti/jobs";
import { storedProperties } from "@tuti/shared/user-properties";
import { z } from "zod";

import { formatProperty, propertyHeadings, storedPropertyFormats } from "@/lib/property-formats";
import { isAdminRole } from "@/lib/roles";

import { actingUserId, defineOperation } from "./define";
import { personPanel, personPanelOutput } from "./conversation-person";
import { propertiesInUse, propertyNames } from "./groups";
import { accountsOf, companyKey, userAccounts } from "./users";

/**
 * Users (the app's page): what it shows besides its lists (users.list, companies.list, changelogSubscribers.list), and a
 * user's own page. The team's; internal.
 */

const usersPageOutput = z.object({
  /** Owners and admins: they have Columns, and Subscribers' Remove. */
  admin: z.boolean(),
  /** project.update's `propertyFormats`, as stored. */
  propertyFormats: z.unknown(),
  /** People: the project's reader groups. */
  groups: z.array(z.object({ key: z.string(), name: z.string() })).optional(),
  /** People: the properties the table shows, in order (those Columns picked that some user still has). */
  columns: z.array(z.string()).optional(),
  /** People: every property users have, for Columns (owners and admins only: none for anyone else). */
  properties: z.array(z.string()).optional(),
  /** Subscribers: why its emails don't all go (the project's email paused, or its portal private); null when they do. */
  notSending: z.string().nullable().optional(),
});

export const getUsersPage = defineOperation({
  name: "users.page",
  title: "Read the Users page",
  summary: "What the Users page shows beside its lists: its groups, Columns, the properties' formats, and why the changelog isn't emailed to everyone.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  // The view open: each reads only what it shows (People its groups and Columns; Subscribers why it isn't emailed).
  input: z.object({ view: z.enum(["people", "companies", "subscribers"]) }),
  output: usersPageOutput,
  run: async ({ actor, projectId }, { view }): Promise<z.infer<typeof usersPageOutput>> => {
    const [project, member] = await Promise.all([
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { userColumns: true, propertyFormats: true, portalAccess: true } }),
      prisma.teamMember.findUnique({ where: { projectId_userId: { projectId, userId: actingUserId(actor) } }, select: { role: true } }),
    ]);
    const admin = !!member && isAdminRole(member.role);
    const shown = { admin, propertyFormats: project.propertyFormats };
    if (view === "subscribers") {
      // Paused first: then nothing's sent at all, private or not.
      const notSending = (await projectEmailWaits(projectId))
        ? "Your project's email is paused, so nothing is sent until it's resumed."
        : project.portalAccess !== "PUBLIC"
          ? "Your portal is private, so its changelog is emailed only to subscribers who can read it."
          : null;
      return { ...shown, notSending };
    }
    if (view === "companies") {
      return shown;
    }
    const [groups, columns, properties] = await Promise.all([
      prisma.readerGroup.findMany({ where: { projectId }, orderBy: [{ name: "asc" }, { key: "asc" }], select: { key: true, name: true } }),
      propertiesInUse(projectId, project.userColumns),
      admin ? propertyNames(projectId) : [],
    ]);
    return { ...shown, groups, columns, properties };
  },
});

export const getUserPage = defineOperation({
  name: "users.person",
  title: "Read a user's page",
  summary: "One of the project's users, by their id in its app: who they are and their properties, beside all their posts, votes and conversations.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  // As the address has it, decoded: an id no user has finds nothing.
  input: z.object({ id: z.string().min(1) }),
  output: z.object({
    user: z.object({ name: z.string(), image: z.string().nullable(), email: z.string().nullable(), panel: personPanelOutput }).nullable(),
  }),
  run: async ({ projectId }, { id }) => {
    const identity = await prisma.ssoIdentity.findUnique({
      where: { projectId_externalId: { projectId, externalId: id } },
      select: { userId: true, email: true, user: { select: { name: true, image: true } } },
    });
    if (!identity) {
      return { user: null };
    }
    // Their app's address, as it asserted it; what they did with every account that is them, as Users counts it.
    const accounts = await userAccounts(projectId, identity);
    const panel = await personPanel(projectId, { userId: identity.userId, email: identity.email, emailVerified: true, accounts }, { all: true });
    return { user: { name: identity.user.name, image: identity.user.image, email: identity.email, panel } };
  },
});

/** A company's page shows this many of each of its people, votes and conversations a page. */
export const COMPANY_PAGE_SIZE = 25;

const offset = z.number().int().min(0).max(1_000_000).optional();
/** A part of a company's page: a page of it, and how many there are. */
const part = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), total: z.number().int() });

export const getCompanyPage = defineOperation({
  name: "companies.page",
  title: "Read a company's page",
  summary: "One of the project's companies by its name, as Companies groups them: its records, and its people's votes and conversations.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  // The name as the address has it, decoded; matched trimmed and lowercase, as companies.list groups records. Each part's
  // page by its offset.
  input: z.object({ name: z.string().min(1).max(200), people: offset, votes: offset, conversations: offset }),
  output: z.object({
    company: z
      .object({
        name: z.string(),
        /** Every record of that name, oldest first. */
        records: z.array(
          z.object({
            id: z.string(),
            externalId: z.string().nullable(),
            domain: z.string().nullable(),
            properties: z.array(z.object({ key: z.string(), label: z.string(), text: z.string() })),
          }),
        ),
        people: part(z.object({ id: z.string(), name: z.string(), email: z.string().nullable(), image: z.string().nullable() })),
        /** The posts its people voted on (not their own), each once with how many of them did (people, not accounts), latest vote first. */
        votes: part(z.object({ number: z.number().int(), title: z.string(), status: z.enum(Object.values(PostStatus) as [PostStatus, ...PostStatus[]]), votes: z.number().int() })),
        /** Its people's conversations, as their own pages list them, latest first, with whose each is. */
        conversations: part(
          z.object({ number: z.number().int(), subject: z.string(), status: z.enum(["OPEN", "WAITING", "CLOSED"]), lastMessageAt: z.string(), who: z.string() }),
        ),
      })
      .nullable(),
  }),
  run: async ({ projectId }, input) => {
    const key = companyKey(Prisma.sql`${input.name}`);
    const [project, records, since] = await Promise.all([
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { textCompaniesMovedAt: true, propertyFormats: true } }),
      prisma.$queryRaw<{ id: string; externalId: string | null; name: string; domain: string | null; properties: unknown }[]>`
        SELECT id, "externalId", name, domain, properties FROM company
        WHERE "projectId" = ${projectId} AND ${companyKey(Prisma.sql`name`)} = ${key} ORDER BY "createdAt", id`,
      historySince(projectId),
    ]);
    // Its people, as users.list's `company` finds them: once the project's text companies are brought across (CO1b), the
    // members of its records, whatever set them; until then, by the text. Each once, none deleted, with their accounts
    // (as Users counts what they did).
    const member = project.textCompaniesMovedAt
      ? Prisma.sql`EXISTS (SELECT 1 FROM company_member m JOIN company c ON c.id = m."companyId"
          WHERE m."userId" = s."userId" AND c."projectId" = ${projectId} AND ${companyKey(Prisma.sql`c.name`)} = ${key})`
      : Prisma.sql`jsonb_typeof(s.attributes -> 'company') = 'string' AND ${companyKey(Prisma.sql`s.attributes ->> 'company'`)} = ${key}`;
    const person = Prisma.sql`person AS (
      SELECT s."externalId", s.email, u.name, u.image, who.ids FROM sso_identity s JOIN "user" u ON u.id = s."userId" AND u."deletedAt" IS NULL ${accountsOf}
      WHERE s."projectId" = ${projectId} AND ${member})`;
    // Their votes on posts none of their own accounts wrote (as a user's page lists them); merged posts left out, held
    // ones shown, as the team's pages show them.
    const voted = Prisma.sql`person q CROSS JOIN unnest(q.ids) AS a(id) JOIN vote v ON v."userId" = a.id AND v."projectId" = ${projectId}
      JOIN post p ON p.id = v."postId" WHERE p."duplicateOfId" IS NULL AND p."authorId" <> ALL(q.ids)`;
    // Theirs as a person's page has them: with one of their accounts, or started by email from their address, verified;
    // not spam, nor past the plan's history.
    const theirs = Prisma.sql`(c."userId" = ANY(q.ids) OR (c."userId" IS NULL AND c."emailVerified" AND c.email = q.email))`;
    const conversations = Prisma.sql`conversation c WHERE c."projectId" = ${projectId} AND NOT c.spam AND ${visibleConversationsSql(since)}
      AND EXISTS (SELECT 1 FROM person q WHERE ${theirs})`;
    const page = (from = 0) => Prisma.sql`OFFSET ${from} LIMIT ${COMPANY_PAGE_SIZE}`;
    // ponytail: every member's accounts worked out on each read, as companies.list does; a summary per user if projects outgrow it.
    const [[totals], people, votes, talks] = await Promise.all([
      prisma.$queryRaw<[{ people: number; votes: number; conversations: number }]>`
        WITH ${person} SELECT (SELECT count(*) FROM person)::int AS people, (SELECT count(DISTINCT p.id) FROM ${voted})::int AS votes,
          (SELECT count(*) FROM ${conversations})::int AS conversations`,
      prisma.$queryRaw<{ id: string; name: string; email: string | null; image: string | null }[]>`
        WITH ${person} SELECT "externalId" AS id, name, email, image FROM person ORDER BY name, "externalId" ${page(input.people)}`,
      prisma.$queryRaw<{ number: number; title: string; status: PostStatus; votes: number }[]>`
        WITH ${person} SELECT p.number, p.title, p.status, count(DISTINCT q."externalId")::int AS votes FROM ${voted}
        GROUP BY p.id ORDER BY max(v."createdAt") DESC, p.number DESC ${page(input.votes)}`,
      prisma.$queryRaw<{ number: number; subject: string; status: "OPEN" | "WAITING" | "CLOSED"; lastMessageAt: Date; who: string }[]>`
        WITH ${person} SELECT c.number, c.subject, c.status, c."lastMessageAt", (SELECT q.name FROM person q WHERE ${theirs} ORDER BY q.name LIMIT 1) AS who
        FROM ${conversations} ORDER BY c."lastMessageAt" DESC, c.number DESC ${page(input.conversations)}`,
    ]);
    if (records.length === 0 && totals.people === 0) {
      return { company: null };
    }
    const formats = storedPropertyFormats(project.propertyFormats);
    return {
      company: {
        // As Companies names it: the oldest record's name; before the move, with none, the text as asked for.
        name: records[0]?.name ?? input.name.trim(),
        records: records.map(({ id, externalId, domain, properties }) => {
          const stored = storedProperties(properties);
          const headings = propertyHeadings(formats, Object.keys(stored));
          return { id, externalId, domain, properties: Object.entries(stored).map(([key, value]) => ({ key, label: headings.get(key)!, text: formatProperty(formats, key, value) })) };
        }),
        people: { items: people, total: totals.people },
        votes: { items: votes, total: totals.votes },
        conversations: { items: talks, total: totals.conversations },
      },
    };
  },
});
