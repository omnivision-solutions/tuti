import { Prisma, prisma } from "@tuti/db";
import { z } from "zod";

import { defineOperation, OperationError } from "./define";
import { findPost, postNumber, postTags } from "./read";

/**
 * Tags on posts: the team sorts feedback by them ("Billing", "Mobile"). The team's alone: no reader's read, nor a webhook,
 * shows them. A name is the project's once whatever its case (the table's unique index on lower(name)).
 */

const tagId = z.string().min(1).max(200).describe("The tag's id (tags.list)").meta({ examples: ["cm3kt4g0a0001ab12cd34ef56"] });
const tagName = z.string().trim().min(1, "Name the tag").max(40, "Keep it to 40 characters").describe("Its name").meta({ examples: ["Billing"] });
const tagOutput = z
  .object({ id: z.string().describe("Its id").meta({ examples: ["cm3kt4g0a0001ab12cd34ef56"] }), name: z.string().describe("Its name").meta({ examples: ["Billing"] }) })
  .meta({ id: "Tag", description: "A tag the team sorts posts by" });
const tagSelect = { id: true, name: true } as const satisfies Prisma.PostTagSelect;

const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const notFound = () => new OperationError(404, "not_found", "Tag not found");
const taken = () => new OperationError(409, "conflict", "There's a tag with that name already");
// As the unique index compares names (ILIKE would read `_` and `%` as wildcards).
const byName = async (projectId: string, name: string) =>
  (await prisma.$queryRaw<{ id: string; name: string }[]>`SELECT id, name FROM post_tag WHERE "projectId" = ${projectId} AND lower(name) = lower(${name})`)[0];

export const listTags = defineOperation({
  name: "tags.list",
  title: "List tags",
  summary: "List the project's tags, by name, with how many posts each is on. Only the team sees tags",
  method: "GET",
  path: "/tags",
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z
    .object({
      tags: z
        .array(z.object({ ...tagOutput.shape, posts: z.number().int().describe("How many posts have it, merged duplicates left out (their tags go to the post they're merged into)").meta({ examples: [7] }) }))
        .describe("The tags, by name"),
    })
    .describe("The project's tags"),
  run: async ({ projectId }) => {
    // The project said again in the count: without it, Prisma counts every project's taggings first.
    const tags = await prisma.postTag.findMany({ where: { projectId }, orderBy: [{ name: "asc" }, { id: "asc" }], select: { ...tagSelect, _count: { select: { taggings: { where: { post: { projectId, duplicateOfId: null } } } } } } });
    return { tags: tags.map(({ _count, ...tag }) => ({ ...tag, posts: _count.taggings })) };
  },
});

export const createTag = defineOperation({
  name: "tags.create",
  title: "Create a tag",
  summary: "Add a tag to the project. One with that name already (whatever its case) is returned as it is",
  method: "POST",
  path: "/tags",
  scope: "write",
  access: "team",
  input: z.object({ name: tagName }),
  output: tagOutput.describe("The tag"),
  example: { name: "Billing" },
  run: async ({ projectId }, { name }) => {
    // Two people making one name at once (each from a post's picker) both get the one tag.
    try {
      return await prisma.$transaction(async (tx) => {
        // The project first, as its foreign key would take it: an import page holding it (and making tags by name) goes
        // first, rather than each waiting on the other (this name in the unique index, the page's hold on the project).
        await tx.$queryRaw`SELECT 1 FROM project WHERE id = ${projectId} FOR KEY SHARE`;
        return tx.postTag.create({ data: { projectId, name }, select: tagSelect });
      });
    } catch (error) {
      const existing = isUniqueViolation(error) && (await byName(projectId, name));
      if (existing) {
        return existing;
      }
      throw error;
    }
  },
});

export const updateTag = defineOperation({
  name: "tags.update",
  title: "Rename a tag",
  summary: "Rename a tag; the posts it's on keep it",
  method: "PATCH",
  path: "/tags/{id}",
  scope: "write",
  access: "admin",
  errors: [409],
  input: z.object({ id: tagId, name: tagName }),
  output: tagOutput.describe("The tag as it is now"),
  example: { name: "Payments" },
  run: async ({ projectId }, { id, name }) => {
    try {
      const { count } = await prisma.postTag.updateMany({ where: { id, projectId }, data: { name } });
      if (count === 0) {
        throw notFound();
      }
    } catch (error) {
      throw isUniqueViolation(error) ? taken() : error;
    }
    return { id, name };
  },
});

export const deleteTag = defineOperation({
  name: "tags.delete",
  title: "Delete a tag",
  summary: "Delete a tag: it comes off every post, and the posts stay",
  method: "DELETE",
  path: "/tags/{id}",
  scope: "write",
  access: "admin",
  input: z.object({ id: tagId }),
  output: z.object({ deleted: z.string().describe("The id of the tag deleted").meta({ examples: ["cm3kt4g0a0001ab12cd34ef56"] }) }).describe("The tag deleted"),
  run: async ({ projectId }, { id }) => {
    const { count } = await prisma.postTag.deleteMany({ where: { id, projectId } });
    if (count === 0) {
      throw notFound();
    }
    return { deleted: id };
  },
});

const tagIds = z.array(tagId).max(50);

export const setPostTags = defineOperation({
  name: "posts.setTags",
  title: "Tag a post",
  summary: "Add tags to a post and take others off; send at least one. Tags others add or take off meanwhile stay as they set them. A merged post is refused (409): tag the one it was merged into",
  method: "POST",
  path: "/posts/{number}/tags",
  scope: "write",
  access: "team",
  errors: [404, 409],
  input: z
    .object({
      number: postNumber.describe("The post's number").meta({ examples: [42] }),
      add: tagIds.optional().describe("The ids of the tags to add (tags.list)").meta({ examples: [["cm3kt4g0a0001ab12cd34ef56"]] }),
      remove: tagIds.optional().describe("The ids of the tags to take off").meta({ examples: [[]] }),
    })
    .refine((input) => (input.add?.length ?? 0) + (input.remove?.length ?? 0) > 0, "Send a tag to add or take off")
    // The same rule, for the OpenAPI spec (a refine doesn't show up in JSON Schema).
    .meta({ anyOf: [{ required: ["add"] }, { required: ["remove"] }] }),
  output: z.object({ tags: z.array(tagOutput).describe("Its tags, by name") }).describe("The post's tags now"),
  example: { add: ["cm3kt4g0a0001ab12cd34ef56"] },
  run: async ({ projectId }, input) => {
    const post = await findPost(projectId, input.number);
    const add = [...new Set(input.add ?? [])];
    // Only what's asked changes, row by row: two people tagging the post at once both keep theirs. Locks go post, then
    // tags (by id), then taggings: two calls on one post take turns, and tags.delete (its tag, then the tag's taggings)
    // never holds one this waits on while waiting on one this holds.
    await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ duplicateOfId: string | null }[]>`SELECT "duplicateOfId" FROM post WHERE id = ${post.id} FOR NO KEY UPDATE`;
      // Deleted since it was found: as missing as findPost says.
      if (!locked) {
        throw new OperationError(404, "not_found", `There's no post #${input.number}`);
      }
      // Merged, before or while this waited: its tags went to the post it's merged into.
      if (locked.duplicateOfId) {
        throw new OperationError(409, "merged", "This post was merged into another one; tag that one instead");
      }
      const ids = [...new Set([...add, ...(input.remove ?? [])])].sort();
      // The project's, held until this commits: one deleted meanwhile is either gone first (not found) or after (and its taggings with it).
      const found = new Set(
        (await tx.$queryRaw<{ id: string }[]>`SELECT id FROM post_tag WHERE "projectId" = ${projectId} AND id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE`).map((row) => row.id),
      );
      if (add.some((id) => !found.has(id))) {
        throw notFound();
      }
      if (input.remove?.length) {
        await tx.postTagging.deleteMany({ where: { postId: post.id, tagId: { in: input.remove } } });
      }
      if (add.length > 0) {
        await tx.postTagging.createMany({ data: add.map((tagId) => ({ postId: post.id, tagId })), skipDuplicates: true });
      }
    });
    return { tags: await postTags(post.id) };
  },
});

