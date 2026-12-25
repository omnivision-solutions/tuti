import { Prisma, prisma } from "@tuti/db";
import { historySince, visibleConversationsSql } from "@tuti/jobs";
import { z } from "zod";

import { inGroup, storedRule } from "@tuti/shared/group-conditions";
import { readerGroup } from "@/lib/reader-groups";
import { MAX_PROPERTIES, mergeProperties, type Properties, propertyChangesInput, storedProperties } from "@tuti/shared/user-properties";

import { inGroupSql } from "@tuti/jobs";
import { withLockRetries } from "../lock-retries";
import { syncUsers } from "../project-users";
import { subscribe, unsubscribe } from "./changelog-subscribers";
import { defineOperation, OperationError } from "./define";

/**
 * The project's users (server/project-users.ts): the people its app tells Tuti about, with the
 * properties reader groups' conditions match. users.sync is how a team's app (or its AI agent) sends them.
 */

export const MAX_USERS_PER_SYNC = 1000;

const userId = z.string().min(1).max(255);

const when = (description: string) => z.string().describe(description).meta({ examples: ["2026-11-02T09:30:00.000Z"] });

/** A user as the API returns them (UserView, as JSON). */
const userFields = {
  id: z.string().describe("Their id in your app: the `sub` of your SSO tokens").meta({ examples: ["user-42"] }),
  name: z.string().describe("Their name").meta({ examples: ["Sam from Acme"] }),
  email: z.string().nullable().describe("Their email address, or null when your app hasn't given one").meta({ examples: ["e2e-sam@example.com"] }),
  avatar: z.string().nullable().describe("Their picture's URL, or null").meta({ examples: ["https://example.com/avatars/sam.png"] }),
  properties: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]))
    .describe("What your app tells Tuti about them (users.sync's and SSO tokens' `properties`), by name: text, numbers, booleans or lists of text")
    .meta({ examples: [{ plan: "enterprise", seats: 40, features: ["sso"] }] }),
  groups: z
    .array(z.string().meta({ examples: ["enterprise"] }))
    .describe("The keys of the reader groups they're in now: those whose conditions their properties match"),
  createdAt: when("When Tuti first heard of them"),
  updatedAt: when("When they last changed"),
};

const userOutput = z.object(userFields).meta({ id: "User", description: "One of the people your app signs in to Tuti or sends with users.sync" });

const listInput = {
  limit: z.coerce.number().int().min(1).max(100).default(50).describe("How many a page has, up to 100"),
  cursor: z.coerce.number().int().min(0).default(0).describe("Where the page starts: the previous page's `nextCursor`"),
};
const nextCursor = z.string().nullable().describe("The next page's `cursor`, or null on the last page").meta({ examples: ["50"] });

export type UserView = {
  /** Their id in the project's app. */
  id: string;
  name: string;
  email: string | null;
  avatar: string | null;
  properties: Properties;
  /** The keys of the reader groups they're in now. */
  groups: string[];
  createdAt: Date;
  updatedAt: Date;
};

/** What someone did on the project's portal and widget: posts (not merged), votes (on others' posts), conversations (not spam), and when they were last seen there. */
export type UserActivity = { posts: number; votes: number; conversations: number; lastSeenAt: Date | null };

export const USER_SORTS = ["name", "posts", "votes", "conversations", "lastSeen"] as const;

/**
 * Every account a user (`s`, their identity) is in the project's views, as `who.ids`: the account their app signs them
 * in as, and the accounts with their address once it's verified, a teammate's own too (one person, whichever account
 * they used). Who's asking and groups count the team's votes apart (voterIdentities in server/post-lists.ts).
 */
export const accountsOf = Prisma.sql`CROSS JOIN LATERAL (
  SELECT array_agg(o.id) AS ids FROM "user" o
  WHERE o.id = s."userId" OR (s.email IS NOT NULL AND o."emailVerified" AND lower(o.email) = s.email)
) who`;

/** A user's accounts (their identity's user, and those with its address verified, a teammate's too), as accountsOf has them. */
export async function userAccounts(identity: { userId: string; email: string | null }): Promise<string[]> {
  // By lower(email), whatever the capitals, on its index (never Prisma's insensitive equals: ILIKE reads every row, and an
  // address's "_" or "%" matches anything).
  const others = identity.email
    ? await prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM "user" WHERE lower(email) = ${identity.email.toLowerCase()} AND "emailVerified" AND id <> ${identity.userId}`
    : [];
  return [identity.userId, ...others.map((user) => user.id)];
}

/**
 * What users did in the project, as SQL over `person` (their identities' id, "userId" and email): a query each, of
 * `id` and `n`, with no row for someone who did nothing. Last seen is the latest of their time in the widget, their
 * posts, votes and comments, and their messages in conversations: what Tuti sees of them.
 * Everyone's at once, from rows found by the account. Never a subquery per user that compares the project with the
 * user's row: Postgres can't tell which project that is, and reads all its votes again for each user. Nor a join back to
 * `person` or `account` by id, which have no index: where Postgres expects few people and many match, it's a scan for each.
 * ponytail: worked out for every user an activity sort matches; keep a summary per user if projects outgrow it.
 */
function activitySql(projectId: string, shown: Prisma.Sql) {
  // Theirs: with one of their accounts, or started by email from their address, verified.
  const conversations = Prisma.sql`(
    SELECT a.id AS person, c.* FROM account a JOIN conversation c ON c."userId" = a."userId" WHERE c."projectId" = ${projectId}
    UNION ALL
    SELECT q.id, c.* FROM person q JOIN conversation c ON c.email = q.email WHERE c."projectId" = ${projectId} AND c."userId" IS NULL AND c."emailVerified")`;
  return {
    // Held posts (heldAt) aren't counted.
    posts: Prisma.sql`SELECT a.id, count(*)::int AS n FROM account a JOIN post p ON p."authorId" = a."userId"
      WHERE p."projectId" = ${projectId} AND p."duplicateOfId" IS NULL AND p."heldAt" IS NULL GROUP BY a.id`,
    // On others' posts: everyone votes for their own (as a user's page lists them). Each post once, whichever of their accounts voted.
    votes: Prisma.sql`SELECT id, count(*)::int AS n FROM (
        SELECT DISTINCT a.id, v."postId" FROM account a JOIN vote v ON v."userId" = a."userId" JOIN post p ON p.id = v."postId"
        WHERE v."projectId" = ${projectId} AND p."duplicateOfId" IS NULL AND p."heldAt" IS NULL AND p."authorId" <> a.main
          AND NOT EXISTS (SELECT 1 FROM "user" o WHERE o.id = p."authorId" AND o."emailVerified" AND lower(o.email) = a.email)
      ) voted GROUP BY id`,
    conversations: Prisma.sql`SELECT c.person AS id, count(*)::int AS n FROM ${conversations} c WHERE NOT c.spam AND ${shown} GROUP BY c.person`,
    lastSeen: Prisma.sql`SELECT id, max(at) AS n FROM (
        SELECT a.id, w."lastSeenAt" AS at FROM account a JOIN widget_presence w ON w.who = a."userId" WHERE w."projectId" = ${projectId}
        UNION ALL SELECT a.id, p."createdAt" FROM account a JOIN post p ON p."authorId" = a."userId" WHERE p."projectId" = ${projectId}
        UNION ALL SELECT a.id, v."createdAt" FROM account a JOIN vote v ON v."userId" = a."userId" WHERE v."projectId" = ${projectId}
        UNION ALL SELECT a.id, m."createdAt" FROM account a JOIN comment m ON m."authorId" = a."userId" WHERE m."projectId" = ${projectId}
        -- Their own messages: not someone else's on the email (in Cc), who has an address of their own.
        UNION ALL SELECT c.person, cm."createdAt" FROM ${conversations} c JOIN conversation_message cm ON cm."conversationId" = c.id
          WHERE cm.author = 'USER' AND cm."fromAddress" IS NULL
      ) seen GROUP BY id`,
  };
}

/**
 * The users `where` keeps (`s`, with their account `u`), as activitySql reads them: `person`, and `account`, a row for
 * each account a person has (accountsOf's rule), `main` being the one their app signs them in as.
 */
const peopleSql = (where: Prisma.Sql) => Prisma.sql`
  person AS MATERIALIZED (SELECT s.id, s."userId", s.email, s."externalId", u.name FROM sso_identity s JOIN "user" u ON u.id = s."userId" WHERE ${where}),
  account AS MATERIALIZED (
    SELECT id, "userId", "userId" AS main, email FROM person
    UNION ALL
    SELECT q.id, o.id, q."userId", q.email FROM person q JOIN "user" o ON lower(o.email) = q.email AND o."emailVerified" AND o.id <> q."userId"
  )`;

const userSelect = {
  externalId: true,
  email: true,
  properties: true,
  createdAt: true,
  updatedAt: true,
  user: { select: { name: true, image: true } },
} as const;

/** The project's users as views, with the groups each is in (also the inbox's panel beside a conversation). */
export async function viewsOf(projectId: string, users: { externalId: string; email: string | null; properties: unknown; createdAt: Date; updatedAt: Date; user: { name: string; image: string | null } }[]) {
  const groups = await prisma.readerGroup.findMany({ where: { projectId }, select: { key: true, conditions: true, match: true }, orderBy: { key: "asc" } });
  const rules = groups.map((group) => ({ key: group.key, rule: storedRule(group) }));
  return users.map((user): UserView => {
    const properties = storedProperties(user.properties);
    return {
      id: user.externalId,
      name: user.user.name,
      email: user.email,
      avatar: user.user.image,
      properties,
      groups: rules.filter((rule) => inGroup(rule.rule, properties)).map((rule) => rule.key),
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  });
}

/** How many of the project's users (`s`, with their account `u`) `filters` keep. */
async function countUsers(filters: Prisma.Sql[]) {
  const [row] = await prisma.$queryRaw<[{ total: number }]>`
    SELECT count(*)::int AS total FROM sso_identity s JOIN "user" u ON u.id = s."userId" WHERE ${Prisma.join(filters, " AND ")}`;
  return row.total;
}

export const listUsers = defineOperation({
  name: "users.list",
  title: "List users",
  summary: "List the project's users (the people your app signs in or sends with users.sync), by name unless `sort` says otherwise, each with the reader groups they're in now and their activity.",
  method: "GET",
  path: "/users",
  scope: "read",
  access: "team",
  errors: [404],
  input: z.object({
    // As long as an id can be, so Users can find anyone by theirs.
    q: z.string().trim().max(255).optional().describe("Finds users by name, email or their id in your app; whoever has that id exactly comes first"),
    group: readerGroup.optional().describe("Keeps the users in this reader group, by its key"),
    company: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe("Keeps the users at this company, by its name as companies.list gives it"),
    sort: z
      .enum(USER_SORTS)
      .default("name")
      .describe("`name` (A to Z), or puts the most `posts`, `votes` or `conversations` first, or the latest seen (`lastSeen`)"),
    ...listInput,
  }),
  output: z
    .object({
      users: z
        .array(
          z
            .object({
              ...userFields,
              activity: z
                .object({
                  posts: z.number().int().describe("Posts they wrote, not merged into others").meta({ examples: [3] }),
                  votes: z.number().int().describe("Their votes on others' posts").meta({ examples: [12] }),
                  conversations: z
                    .number()
                    .int()
                    .describe("Their conversations with the team, not spam nor past the plan's history")
                    .meta({ examples: [2] }),
                  lastSeenAt: z
                    .string()
                    .nullable()
                    .describe("When Tuti last saw them: in the widget, or writing a post, vote, comment or message; null if never")
                    .meta({ examples: ["2026-11-18T16:05:00.000Z"] }),
                })
                .describe("What they did on the portal and widget"),
            })
            .meta({ description: "A user, with their activity" }),
        )
        .describe("A page of users"),
      nextCursor,
      total: z.number().int().describe("Counts the users that match, all of them, on every page").meta({ examples: [128] }),
    })
    .describe("A page of the project's users"),
  example: { q: "acme.com", group: "enterprise", limit: 20 },
  run: async ({ projectId }, input) => {
    // Their conversations as the inbox shows them: not those past the plan's history.
    const activity = activitySql(projectId, visibleConversationsSql(await historySince(projectId)));
    const filters = [Prisma.sql`s."projectId" = ${projectId}`];
    if (input.q) {
      const like = `%${input.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      filters.push(Prisma.sql`(s."externalId" = ${input.q} OR s.email ILIKE ${like} OR u.name ILIKE ${like})`);
    }
    if (input.company) {
      // As companies.list has them: once the project's text companies are brought across (CO1b), the members of its
      // records of that name, compared as a text company is matched (trimmed, lowercase), so the text a caller holds for
      // someone still finds them; else the text, compared the same way.
      const { textCompaniesMovedAt } = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { textCompaniesMovedAt: true } });
      filters.push(
        textCompaniesMovedAt
          ? Prisma.sql`EXISTS (SELECT 1 FROM company_member m JOIN company c ON c.id = m."companyId"
              WHERE m."userId" = s."userId" AND c."projectId" = ${projectId} AND ${companyKey(Prisma.sql`c.name`)} = ${companyKey(Prisma.sql`${input.company}`)}) AND u."deletedAt" IS NULL`
          : Prisma.sql`jsonb_typeof(s.attributes -> 'company') = 'string' AND ${companyKey(Prisma.sql`s.attributes ->> 'company'`)} = ${companyKey(Prisma.sql`${input.company}`)}`,
      );
    }
    if (input.group !== undefined) {
      const group = await prisma.readerGroup.findUnique({ where: { projectId_key: { projectId, key: input.group } }, select: { conditions: true, match: true } });
      if (!group) {
        throw new OperationError(404, "not_found", `There's no group “${input.group}”`);
      }
      filters.push(inGroupSql(storedRule(group), Prisma.sql`s`));
    }
    // ponytail: offset cursors, like posts.list; switch to keyset pagination if projects get very large.
    // By name, the page is picked first and its activity worked out after; an activity sort needs everyone's.
    // Every match is sorted anyway, so counting them all here (`total`) adds little: holding them for the count took about
    // a tenth more on 100k+ users, where a count of its own took over half as long again (and could disagree with the page).
    const matching = Prisma.join(filters, " AND ");
    const exactFirst = input.q ? Prisma.sql`(s."externalId" = ${input.q}) DESC, ` : Prisma.empty;
    const slice = Prisma.sql`OFFSET ${input.cursor} LIMIT ${input.limit + 1}`;
    const page =
      input.sort === "name"
        ? await prisma.$queryRaw<{ id: string; total: number }[]>`
            SELECT s.id, count(*) OVER ()::int AS total FROM sso_identity s JOIN "user" u ON u.id = s."userId"
            WHERE ${matching} ORDER BY ${exactFirst}u.name, s."externalId" ${slice}`
        : await prisma.$queryRaw<{ id: string; total: number }[]>`
            WITH ${peopleSql(matching)},
            -- Everyone who matches, once each, with what they did (null for nothing, so last).
            tally AS (
              SELECT id, max(name) AS name, max("externalId") AS "externalId", max(n) AS n FROM (
                SELECT id, name, "externalId", NULL AS n FROM person UNION ALL SELECT id, NULL, NULL, n FROM (${activity[input.sort]}) did
              ) everyone GROUP BY id
            )
            SELECT s.id, count(*) OVER ()::int AS total FROM tally s
            ORDER BY ${exactFirst}s.n DESC NULLS LAST, s.name, s."externalId" ${slice}`;
    const ids = page.slice(0, input.limit).map((row) => row.id);
    const [users, counts] = await Promise.all([
      prisma.ssoIdentity.findMany({ where: { id: { in: ids } }, select: { id: true, ...userSelect } }),
      ids.length === 0
        ? []
        : prisma.$queryRaw<({ id: string } & Omit<UserActivity, "lastSeenAt"> & { lastSeen: Date | null })[]>`
            WITH ${peopleSql(Prisma.sql`s.id IN (${Prisma.join(ids)})`)}
            SELECT id, coalesce(posts.n, 0) AS posts, coalesce(votes.n, 0) AS votes, coalesce(conversations.n, 0) AS conversations, seen.n AS "lastSeen"
            FROM person LEFT JOIN (${activity.posts}) posts USING (id) LEFT JOIN (${activity.votes}) votes USING (id)
              LEFT JOIN (${activity.conversations}) conversations USING (id) LEFT JOIN (${activity.lastSeen}) seen USING (id)`,
    ]);
    const byId = new Map(users.map((user) => [user.id, user]));
    const activityOf = new Map(counts.map(({ id, lastSeen, ...counts }) => [id, { ...counts, lastSeenAt: lastSeen } satisfies UserActivity]));
    const views = await viewsOf(projectId, ids.map((id) => byId.get(id)!));
    return {
      users: views.map((view, i) => ({ ...view, activity: activityOf.get(ids[i]!)! })),
      nextCursor: page.length > input.limit ? String(input.cursor + input.limit) : null,
      // Past the last page there's no row to count on: counted on its own.
      total: page[0]?.total ?? (input.cursor === 0 ? 0 : await countUsers(filters)),
    };
  },
});

export const getUser = defineOperation({
  name: "users.get",
  title: "Get a user",
  summary: "Get one of the project's users by their id in your app, with the reader groups they're in now.",
  method: "GET",
  path: "/users/{user}",
  scope: "read",
  access: "team",
  input: z.object({ user: userId.describe("Their id in your app") }),
  output: userOutput.describe("The user"),
  run: async ({ projectId }, input) => {
    const user = await prisma.ssoIdentity.findUnique({ where: { projectId_externalId: { projectId, externalId: input.user } }, select: userSelect });
    if (!user) {
      throw new OperationError(404, "not_found", `There's no user “${input.user}”`);
    }
    return (await viewsOf(projectId, [user]))[0]!;
  },
});

const userInput = z.object({
  id: userId.describe("Their id in your app: the `sub` of your SSO tokens"),
  name: z.string().trim().min(1).max(100).optional().describe("Their name"),
  email: z.email().max(320).nullable().optional().describe("Their email address; null removes it"),
  avatar: z.url({ protocol: /^https?$/ }).max(2048).nullable().optional().describe("Their picture's URL (http or https); null removes it"),
  properties: propertyChangesInput
    .optional()
    .describe(
      `Sets the ones it names, keeping the rest: strings (up to 200 characters), numbers, booleans or lists of strings, or null, which removes one. Reader groups' conditions match them; up to ${MAX_PROPERTIES} per user`,
    ),
  subscribedToChangelog: z
    .boolean()
    .optional()
    .describe(
      "Applied apart from the users (a refused call changes neither; if a call fails partway, sending it again finishes it). `true` subscribes their address once saved, as changelogSubscribers.add (never one that unsubscribed or turned your project's emails off: `changelogSkipped` says so); `false` removes it, the one they had before this call too, as changelogSubscribers.remove",
    ),
});

export const syncUsersOperation = defineOperation({
  name: "users.sync",
  title: "Add or update users",
  summary: `Add or change the project's users, up to ${MAX_USERS_PER_SYNC} at once, by their \`id\` in your app. Only what's given changes, and it's all or nothing. Someone signed in to your portal with a verified address is in the reader groups of the users with that email.`,
  method: "POST",
  path: "/users",
  scope: "write",
  access: "admin",
  input: z.object({
    users: z
      .array(userInput)
      .min(1, "Send at least one user")
      .max(MAX_USERS_PER_SYNC, `Up to ${MAX_USERS_PER_SYNC} users at once`)
      .refine((users) => new Set(users.map((user) => user.id)).size === users.length, "Each user once")
      .describe(`The users to add or change, each once, up to ${MAX_USERS_PER_SYNC}`),
  }),
  output: z
    .object({
      created: z.number().int().describe("How many users were new").meta({ examples: [1] }),
      updated: z.number().int().describe("How many were there already and updated").meta({ examples: [0] }),
      changelogSkipped: z
        .array(
          z.object({
            user: z.string().describe("Their id in your app").meta({ examples: ["user-42"] }),
            reason: z
              .enum(["unsubscribed", "opted_out", "no_email"])
              .describe("`unsubscribed`: they unsubscribed themselves; `opted_out`: your project's emails to them are off; `no_email`: they have no address")
              .meta({ examples: ["unsubscribed"] }),
          }),
        )
        .describe("The users `subscribedToChangelog: true` didn't subscribe, and why"),
    })
    .describe("How many users were added and how many changed"),
  example: {
    users: [{ id: "user-42", name: "Sam from Acme", email: "e2e-sam@example.com", properties: { plan: "enterprise", seats: 40, features: ["sso"], trial: null } }],
  },
  run: async ({ projectId }, input) => {
    const ids = (on: boolean) => input.users.filter((user) => user.subscribedToChangelog === on).map((user) => user.id);
    const [on, off] = [ids(true), ids(false)];
    // `false`: the address they have now stops first, so one the sync changes or clears stops too, and a failure later
    // leaves it to a retry of the same call, which finds it again. Its one refusal (past 50 properties, as syncUsers
    // has it) is made before that, so a refused call changes nothing.
    if (off.length > 0) {
      const changing = input.users.filter((user) => user.properties);
      const stored = changing.length
        ? await prisma.ssoIdentity.findMany({ where: { projectId, externalId: { in: changing.map((user) => user.id) } }, select: { externalId: true, properties: true } })
        : [];
      const before = new Map(stored.map((identity) => [identity.externalId, identity.properties]));
      const over = changing.find((user) => mergeProperties(storedProperties(before.get(user.id) ?? {}), user.properties!).dropped.length > 0);
      if (over) {
        throw new OperationError(400, "invalid_input", `“${over.id}” would have more than ${MAX_PROPERTIES} properties`);
      }
      await unsubscribe(projectId, { users: off });
    }
    const { created } = await syncUsers(
      projectId,
      input.users.map((user) => ({ externalId: user.id, name: user.name, image: user.avatar, email: user.email, properties: user.properties })),
      { strict: true },
    );
    // After the users, so their addresses are the ones just given.
    if (off.length > 0) {
      await unsubscribe(projectId, { users: off });
    }
    const changelogSkipped = on.length > 0 ? (await subscribe(projectId, { users: on })).skipped.map(({ user, reason }) => ({ user: user!, reason })) : [];
    return { created, updated: input.users.length - created, changelogSkipped };
  },
});

export const deleteUser = defineOperation({
  name: "users.delete",
  title: "Delete a user",
  summary:
    "Delete one of the project's users by their id in your app, when they delete their account there or ask to be forgotten: their details, votes, likes, follows, reactions, sessions and changelog subscription go; their posts, comments and conversations stay as by \"Deleted user\", without their address.",
  method: "DELETE",
  path: "/users/{user}",
  scope: "write",
  access: "admin",
  input: z.object({ user: userId.describe("Their id in your app; signed in or synced again later, the same id is a new, empty user") }),
  output: z.object({ deleted: z.string().describe("The deleted user's id in your app").meta({ examples: ["user-42"] }) }).describe("The user is gone"),
  run: async ({ projectId }, input) => {
    // Posts locked in another order by a vote at once can deadlock it: Postgres aborts one, and an aborted delete runs again.
    await withLockRetries(() =>
      prisma.$transaction(
        async (tx) => {
          // Locked with everyone else who has their address, in one statement and in syncUsers' order (by id in the app), so
          // a sign-in or sync at once waits, then makes them anew, and two deletes of users sharing an address queue rather
          // than deadlock: the second finds the first gone. Their address read first, unlocked; changed meanwhile, again.
          let identity: { id: string; userId: string; email: string | null; externalId: string } | undefined;
          for (;;) {
            const [seen] = await tx.$queryRaw<{ email: string | null }[]>`
              SELECT email FROM sso_identity WHERE "projectId" = ${projectId} AND "externalId" = ${input.user}`;
            if (!seen) {
              throw new OperationError(404, "not_found", `There's no user “${input.user}”`);
            }
            const locked = await tx.$queryRaw<{ id: string; userId: string; email: string | null; externalId: string }[]>`
              SELECT id, "userId", email, "externalId" FROM sso_identity
              WHERE "projectId" = ${projectId} AND ("externalId" = ${input.user} OR email = ${seen.email})
              ORDER BY "externalId" FOR UPDATE`;
            identity = locked.find((row) => row.externalId === input.user);
            if (!identity) {
              throw new OperationError(404, "not_found", `There's no user “${input.user}”`);
            }
            if (identity.email === seen.email) {
              break;
            }
          }
          const { userId } = identity;
          // Their address, unless it's someone else's too (as inbound.ts userWithAddress finds people by it): another of
          // the project's users with it (a shared mailbox), or an account that verified it (theirs, made on the portal,
          // isn't touched). Then nothing goes by it: the messages, conversations and subscription are that person's too.
          const shared =
            !!identity.email &&
            ((await tx.ssoIdentity.count({ where: { projectId, email: identity.email, id: { not: identity.id } } })) > 0 ||
              (
                await tx.$queryRaw<unknown[]>`
                  SELECT 1 FROM "user" u WHERE lower(u.email) = ${identity.email} AND u."emailVerified" AND NOT EXISTS (SELECT 1 FROM sso_identity s WHERE s."userId" = u.id) LIMIT 1`
              ).length > 0);
          const email = shared ? null : identity.email;
          // The posts they voted on, locked first as votes.set and merges lock them (a merge moving their votes finishes,
          // and the post it moved them to is found on the next pass), then counted again without their votes.
          const voted: string[] = [];
          for (;;) {
            const found = (await tx.vote.findMany({ where: { userId, postId: { notIn: voted } }, orderBy: { postId: "asc" }, select: { postId: true } })).map(
              (vote) => vote.postId,
            );
            if (found.length === 0) {
              break;
            }
            await tx.$queryRaw`SELECT id FROM post WHERE id = ANY(${found}::text[]) ORDER BY id FOR NO KEY UPDATE`;
            voted.push(...found);
          }
          // Every post the delete touched is counted again, with one a vote landed on since (votes.set never waits on this).
          const removed = await tx.$queryRaw<{ postId: string }[]>`DELETE FROM vote WHERE "userId" = ${userId} RETURNING "postId"`;
          const counted = [...new Set([...voted, ...removed.map((vote) => vote.postId)])];
          if (counted.length > 0) {
            // Locked first, in a statement of its own: a recount waiting on a vote's post lock would count from before it.
            await tx.$queryRaw`SELECT id FROM post WHERE id = ANY(${counted}::text[]) ORDER BY id FOR NO KEY UPDATE`;
            await tx.$executeRaw`UPDATE post SET "voteCount" = (SELECT count(*) FROM vote WHERE "postId" = post.id) WHERE id = ANY(${counted}::text[])`;
          }
          // A shared address's own: what it emailed in was filed under whoever of its users was synced last (inbound.ts
          // userWithAddress), this one maybe. Those go back to the address, which still answers them, as they were.
          if (shared) {
            // Only those they wrote nothing else in: handed back, one is the other users' with the address too (the
            // widget lists it for them, every message from the user as the reader's own), and what they wrote in the
            // widget isn't theirs. Those stay with them, anonymised like the rest.
            const handedBack = await tx.$queryRaw<{ id: string }[]>`
              UPDATE conversation c SET "userId" = NULL, email = ${identity.email}, "emailVerified" = true
              WHERE c."projectId" = ${projectId} AND c."userId" = ${userId} AND c.origin = 'EMAIL'
                AND EXISTS (SELECT 1 FROM inbound_email i WHERE i."conversationId" = c.id AND i.sender = ${identity.email})
                AND NOT EXISTS (
                  SELECT 1 FROM conversation_message m
                  WHERE m."conversationId" = c.id AND m.author = 'USER' AND m."authorId" = ${userId} AND m.channel <> 'EMAIL'
                )
              RETURNING c.id`;
            // The mailbox's messages in them are the address's, as those it sends from now on.
            await tx.conversationMessage.updateMany({
              where: { conversationId: { in: handedBack.map((row) => row.id) }, author: "USER", authorId: userId },
              data: { authorId: null },
            });
          }
          // Their conversations, and those started by email from their address, verified (as their page counts them):
          // kept for the team, as the deleted user's, without the address.
          const conversations = (
            await tx.conversation.findMany({
              where: { projectId, OR: [{ userId }, ...(email ? [{ userId: null, emailVerified: true, email }] : [])] },
              select: { id: true },
            })
          ).map((conversation) => conversation.id);
          await tx.conversation.updateMany({ where: { id: { in: conversations } }, data: { userId, email: null, name: null, emailVerified: false } });
          // The words of a sender rule that filed one ("Sender address starts with kim.lee@") name them: gone, the reason's
          // own words stand in. A rule on what it says is the team's words, and stays.
          const senderRule = ["Sender domain", "Sender address", "Sender name"].map((field) => `${field} %`);
          await tx.conversation.updateMany({
            where: { id: { in: conversations }, OR: senderRule.map((like) => ({ spamPhrase: { startsWith: like.slice(0, -1) } })) },
            data: { spamPhrase: null },
          });
          // And from their Activity's spam filter rows, which say the same (W16).
          await tx.$executeRaw`UPDATE conversation_event SET details = details - 'phrase'
            WHERE "conversationId" = ANY(${conversations}::text[]) AND kind = 'spam_filter' AND details->>'phrase' LIKE ANY(${senderRule}::text[])`;
          // Whichever address it came from (one users.sync has changed since too). A later email from it then finds none of
        // these by an earlier one (inbound.ts, replies to a signed-out visitor's address) and starts a conversation anew.
          // Its Reply-To too, which may be another of their addresses.
          await tx.inboundEmail.updateMany({ where: { conversationId: { in: conversations } }, data: { sender: "", replyTo: null, sentTo: [] } });
          // What marking their conversations taught the spam filter about their address goes too, and every mark on the
          // address erased. An entry an owner or admin put on a list stays: the team's own rule, not this person's record.
          await tx.spamSender.deleteMany({
            where: { projectId, conversationId: { not: null }, OR: [{ conversationId: { in: conversations } }, ...(email ? [{ sender: email }] : [])] },
          });
          if (email) {
            // Wherever they wrote from it. In theirs, none: the conversation's person wrote it (Deleted user now). In someone
            // else's (Cc'd on it), "Deleted user" in its place, as none there would say that person wrote it. By the
            // project's conversations (indexed), not every message. lower() = lower(), not Prisma's insensitive equals:
            // that's ILIKE, where "_" or "%" would match someone else's.
            await tx.$executeRaw`UPDATE conversation_message m
              SET "fromAddress" = CASE WHEN m."conversationId" = ANY(${conversations}::text[]) THEN NULL ELSE 'Deleted user' END
              FROM conversation c WHERE c.id = m."conversationId" AND c."projectId" = ${projectId} AND lower(m."fromAddress") = ${email}`;
            await tx.inboundEmail.updateMany({ where: { projectId, sender: email }, data: { sender: "", replyTo: null } });
            await tx.inboundEmail.updateMany({ where: { projectId, replyTo: email }, data: { replyTo: null } });
            // And from the addresses others' emails were sent to (Cc'd on them).
            await tx.$executeRaw`UPDATE inbound_email SET "sentTo" = array_remove("sentTo", ${email}) WHERE "projectId" = ${projectId} AND ${email} = ANY("sentTo")`;
            await tx.changelogSubscriber.deleteMany({ where: { projectId, email } });
          }
          await tx.postSubscription.deleteMany({ where: { userId } });
          await tx.changelogReaction.deleteMany({ where: { userId } });
          await tx.commentLike.deleteMany({ where: { userId } });
          await tx.changelogSeen.deleteMany({ where: { userId } });
          await tx.emailPreference.deleteMany({ where: { userId } });
          await tx.emailOptOut.deleteMany({ where: { userId } });
          await tx.widgetPresence.deleteMany({ where: { projectId, who: userId } });
          await tx.portalHandoff.deleteMany({ where: { userId } });
          // What an import noted of them (a contact in the other tool is this user): a later import makes them anew.
          await tx.importedRecord.deleteMany({ where: { projectId, localId: userId } });
          // The companies they were at here (the companies stay, the team's record of them).
          await tx.companyMember.deleteMany({ where: { userId, company: { projectId } } });
          // Signed out everywhere: the portal's sessions end, and the widget's tokens stop working (canActIn).
          await tx.session.deleteMany({ where: { userId } });
          await tx.account.deleteMany({ where: { userId } });
          await tx.ssoIdentity.delete({ where: { id: identity.id } });
          // Its placeholder address freed, so the same id is a new user later.
          await tx.user.update({
            where: { id: userId },
            data: { name: "Deleted user", image: null, imageId: null, email: `deleted-${userId}@users.tuti.invalid`, emailVerified: false, deletedAt: new Date() },
          });
        },
        { timeout: 30_000 },
      ),
    );
    return { deleted: input.user };
  },
});

/**
 * A company's name as companies.list groups records and users.list's `company` matches them (CO1b): trimmed and
 * lowercase, one expression for both, so they can't disagree on who's at a company.
 */
export const companyKey = (name: Prisma.Sql) => Prisma.sql`lower(btrim(${name}))`;

/**
 * Each person (`identity`, their sso_identity) at each of the project's companies once, as companies.list groups them:
 * by the name trimmed and lowercase (companyKey), as users.list's `company` and a company's page find them, so "Acme" and
 * "acme " are one company. From the records once the project's text companies are brought across (CO1b:
 * moveTextCompanies, `moved`): named as the oldest such company names itself, with the oldest such company's domain
 * that has one; each person once though several sources (or several companies of that name) put them there, and no
 * deleted user (a release before CO1's users.delete left their memberships). Until then, by the text, named as most of
 * the project's users spell it (trimmed; ties alphabetically), with no domain. `identities` (a query of sso_identity
 * ids), when given, keeps those people only, read first: what it costs follows them, not the project.
 */
export function companyMembers(projectId: string, moved: boolean, identities?: Prisma.Sql) {
  const only = identities ? Prisma.sql`AND s.id IN (${identities})` : Prisma.empty;
  if (moved) {
    return Prisma.sql`
      WITH mine AS (
        SELECT DISTINCT ${companyKey(Prisma.sql`c.name`)} AS key, s.id AS identity
        FROM sso_identity s JOIN "user" u ON u.id = s."userId" AND u."deletedAt" IS NULL
          JOIN company_member m ON m."userId" = s."userId" JOIN company c ON c.id = m."companyId" AND c."projectId" = ${projectId}
        WHERE s."projectId" = ${projectId} ${only}
      ),
      named AS (
        SELECT ${companyKey(Prisma.sql`name`)} AS key, (array_agg(name ORDER BY "createdAt", id))[1] AS name,
          (array_agg(domain ORDER BY "createdAt", id) FILTER (WHERE domain IS NOT NULL))[1] AS domain
        FROM company WHERE "projectId" = ${projectId} AND ${companyKey(Prisma.sql`name`)} IN (SELECT key FROM mine) GROUP BY 1
      )
      SELECT named.name, named.domain, mine.identity FROM mine JOIN named USING (key)`;
  }
  const text = Prisma.sql`btrim(s.attributes ->> 'company')`;
  const key = companyKey(Prisma.sql`s.attributes ->> 'company'`);
  const hasText = Prisma.sql`s."projectId" = ${projectId} AND jsonb_typeof(s.attributes -> 'company') = 'string' AND ${text} <> ''`;
  // ponytail: the spelling is counted over the project's users of those names; only until the project's text companies
  // are moved (minutes after a deploy), then the records.
  return Prisma.sql`
    WITH mine AS (SELECT ${key} AS key, s.id AS identity FROM sso_identity s WHERE ${hasText} ${only}),
    named AS (
      SELECT DISTINCT ON (key) key, name FROM (
        SELECT ${key} AS key, ${text} AS name, count(*) AS users FROM sso_identity s
        WHERE ${hasText} AND ${key} IN (SELECT key FROM mine) GROUP BY 1, 2
      ) spelling
      ORDER BY key, users DESC, name
    )
    SELECT named.name, NULL::text AS domain, mine.identity FROM mine JOIN named USING (key)`;
}

export const COMPANY_SORTS = ["users", "votes", "total"] as const;

export const listCompanies = defineOperation({
  name: "companies.list",
  title: "List companies",
  summary: "List the companies your users are at, the most users first unless `sort` says otherwise. users.list's `company` lists a company's users.",
  method: "GET",
  path: "/companies",
  scope: "read",
  access: "team",
  input: z.object({
    sort: z.enum(COMPANY_SORTS).default("users").describe("The most `users` first, the most `votes`, or the biggest `total`"),
    ...listInput,
  }),
  output: z
    .object({
      property: z
        .string()
        .nullable()
        .describe("The number property `total` adds up: Who's asking, as picked in project.update (`askingProperty`); null if none is")
        .meta({ examples: ["mrr"] }),
      companies: z
        .array(
          z
            .object({
              name: z.string().describe("The company's name").meta({ examples: ["Acme"] }),
              users: z.number().int().describe("How many of your users are at it").meta({ examples: [12] }),
              votes: z.number().int().describe("Its users' votes on others' posts, each counted once").meta({ examples: [30] }),
              total: z.number().nullable().describe("The sum of `property` over its users who have it as a number; null when none is picked or none of them has one").meta({ examples: [4800] }),
              domain: z
                .string()
                .nullable()
                .describe("Its domain: the oldest of its records that has one; null when none has")
                .meta({ examples: ["acme.com"] }),
            })
            .meta({ description: "A company your users are at" }),
        )
        .describe("A page of companies"),
      nextCursor,
    })
    .describe("A page of companies"),
  example: { sort: "total", limit: 20 },
  run: async ({ projectId }, input) => {
    const { askingProperty, textCompaniesMovedAt } = await prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { askingProperty: true, textCompaniesMovedAt: true },
    });
    const total = askingProperty
      ? Prisma.sql`sum(CASE WHEN jsonb_typeof(attributes -> ${askingProperty}::text) = 'number' THEN (attributes ->> ${askingProperty}::text)::numeric END)`
      : Prisma.sql`NULL::numeric`;
    // Each person at each company once (companyMembers), with their properties and accounts.
    const person = Prisma.sql`person AS (
        SELECT m.name, m.domain, s.attributes, who.ids, coalesce(s.email, s.id) AS who FROM (${companyMembers(projectId, textCompaniesMovedAt !== null)}) m
          JOIN sso_identity s ON s.id = m.identity ${accountsOf}
      ),
      company AS (SELECT name, domain, count(*)::int AS users, ${total} AS total FROM person GROUP BY name, domain)`;
    // A company's votes: each person's once per post, by their address (which links their accounts: accountsOf), though
    // two of its users share it or they voted from two of their accounts; on posts none of their accounts wrote, as a
    // user's are counted; of the companies in `scope`.
    const votes = (scope: Prisma.Sql) => Prisma.sql`votes AS (
        SELECT q.name, count(DISTINCT (v."postId", q.who))::int AS votes
        FROM person q JOIN ${scope} USING (name) CROSS JOIN unnest(q.ids) AS a(id)
          JOIN vote v ON v."userId" = a.id JOIN post p ON p.id = v."postId"
        WHERE v."projectId" = ${projectId} AND p."duplicateOfId" IS NULL AND p."heldAt" IS NULL AND p."authorId" <> ALL(q.ids)
        GROUP BY q.name
      )`;
    const page = Prisma.sql`OFFSET ${input.cursor} LIMIT ${input.limit + 1}`;
    // By users or total, the page of companies first and then its votes; by votes, every company's, to pick the page.
    // ponytail: every user's accounts worked out to group them, as Users' vote sort does; a summary per user if projects
    // outgrow it. The total as text, as voterTotals has it: numbers JavaScript can hold may add up past what float8 can
    // (then it's Infinity, not an error).
    const rows =
      input.sort === "votes"
        ? await prisma.$queryRaw<{ name: string; domain: string | null; users: number; votes: number; total: string | null }[]>`
            WITH ${person}, ${votes(Prisma.sql`company`)}
            SELECT company.name, company.domain, company.users, company.total::text AS total, coalesce(votes.votes, 0) AS votes
            FROM company LEFT JOIN votes USING (name) ORDER BY votes DESC, company.users DESC, company.name ${page}`
        : await prisma.$queryRaw<{ name: string; domain: string | null; users: number; votes: number; total: string | null }[]>`
            WITH ${person},
            page AS (
              SELECT * FROM company
              ORDER BY ${input.sort === "total" ? Prisma.sql`total DESC NULLS LAST, ` : Prisma.empty}users DESC, name ${page}
            ),
            ${votes(Prisma.sql`page`)}
            SELECT page.name, page.domain, page.users, page.total::text AS total, coalesce(votes.votes, 0) AS votes
            FROM page LEFT JOIN votes USING (name)
            ORDER BY ${input.sort === "total" ? Prisma.sql`page.total DESC NULLS LAST, ` : Prisma.empty}page.users DESC, page.name`;
    return {
      property: askingProperty,
      companies: rows.slice(0, input.limit).map((row) => ({ ...row, total: row.total === null ? null : Number(row.total) })),
      nextCursor: rows.length > input.limit ? String(input.cursor + input.limit) : null,
    };
  },
});
