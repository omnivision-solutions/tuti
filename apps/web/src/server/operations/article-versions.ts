import { docHeadings, type Doc } from "@tuti/content";
import { prisma } from "@tuti/db";
import { aiEnabled, LANGUAGE_CODES } from "@tuti/shared";
import { z } from "zod";

import { NO_AI_WAITING } from "@/lib/changelog-versions";
import { languagePrefix } from "@/lib/language-addresses";

import { articleLanguages } from "../changelog-languages";
import { displayDoc } from "../content";
import { portalAddress } from "../custom-domains";
import { mediaUrls } from "../media-urls";
import { actingUserId, defineOperation } from "./define";
import { behindChanges, readArticleVersion, saveArticleVersionText } from "./translations";

/** An article's versions in other languages, from its editor's language pill (docs/plan.md L11): the editor's read and its Save. */

// As the address has it (`?language=`), any value: one the article has no version in (empty, unknown) reads none.
const language = z.string();

/**
 * An article's version in `language`, as its editor opens it from the pill (`?language=`): its text (its draft, else
 * what's published; neither yet, the default language's, to write over), its state and token, the sections behind the
 * default language and what changed there, and the pill's languages. `view` null: no such version (the article isn't
 * published, is a sample, or the project hasn't that language), so the page shows the article's own editor.
 */
export const getArticleLanguageVersion = defineOperation({
  name: "docs.articleVersion",
  title: "Read an article's version in another language",
  summary: "An article's version in another language as its editor shows it, with what changed in the default language.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({ slug: z.string().min(1), language }),
  output: z.object({
    view: z
      .object({
        version: z.unknown(),
        languages: z.array(z.unknown()),
        defaultName: z.string(),
        /** The way back, as the article's editor in its default language has it: its collection, else Docs. */
        back: z.object({ href: z.string(), label: z.string() }),
        /** The version on the help center: null while it isn't published there, or the article is served nowhere public. */
        url: z.string().nullable(),
        /** Its caller can open Settings → Languages (an owner or admin): the language picker links there. */
        canManageLanguages: z.boolean(),
        behind: z.object({ sections: z.array(z.string()), gone: z.array(z.unknown()), ask: z.unknown() }),
        /** What changed in the default language in the sections behind it. */
        changes: z.array(z.unknown()),
        mediaUrls: z.record(z.string(), z.string()).nullable(),
        /** Update those sections is offered (AI on). */
        ai: z.boolean(),
        /** The text column's width, the default language's editor's (its text has two or more headings): the same in every language. */
        wide: z.boolean(),
      })
      .nullable(),
  }),
  run: async ({ actor, projectId }, input) => {
    const [article, project, member] = await Promise.all([
      prisma.article.findFirst({
        where: { projectId, slug: input.slug, deletedAt: null },
        select: { slug: true, title: true, body: true, content: true, publishedAt: true, sample: true, listing: true, collection: { select: { slug: true, name: true } }, changes: { select: { content: true, body: true, collection: { select: { slug: true, name: true } } } } },
      }),
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } }),
      prisma.teamMember.findUnique({ where: { projectId_userId: { projectId, userId: actingUserId(actor) } }, select: { role: true } }),
    ]);
    const languages = article && (await articleLanguages(projectId, project.slug, article));
    const opened = languages?.slice(1).find((one) => one.code === input.language);
    if (!article || !languages || !opened || !(LANGUAGE_CODES as readonly string[]).includes(opened.code)) {
      return { view: null };
    }
    const code = opened.code as (typeof LANGUAGE_CODES)[number];
    // Its state from the read its text and token come from, not the pill's (read before it).
    const { read, state, waiting, behind } = await readArticleVersion(projectId, article.slug, code);
    // Its draft, else its published text; neither yet: the default language's, to write over.
    const text = read.draft ?? (read.publishedAt ? read : null);
    const version = {
      code: opened.code,
      name: opened.name,
      state,
      keepUpToDate: read.keepUpToDate,
      version: read.version,
      waiting: waiting ?? (state === "waiting" ? NO_AI_WAITING : null),
      title: text?.title || article.title,
      content: (text?.content ?? displayDoc(article)) as Doc,
      own: text !== null,
      draft: read.draft !== null,
      /** Out on the help center (a draft on top or not). */
      published: read.publishedAt !== null,
    };
    const changes = behind.sections.length > 0 ? await behindChanges(projectId, article.slug, code) : [];
    // Its media: the version's text, and what changed in the default language's since (its diffs).
    const media = await mediaUrls(version.content, ...changes.flatMap((change) => [change.before, change.after].filter((doc) => doc !== null)));
    // The way back: the English editor's, from its unpublished changes' collection if it has some (docs.article's `edited`).
    const edited = article.changes ?? article;
    const { collection } = edited;
    return {
      view: {
        version,
        languages,
        defaultName: languages[0]!.name,
        back: collection
          ? { href: `/app/${project.slug}/help-center/collections/${collection.slug}`, label: collection.name }
          : { href: `/app/${project.slug}/help-center`, label: "Help center" },
        // Its English address, which the help center sends on to the version's own.
        url: version.published && article.listing !== "HIDDEN" && article.listing !== "AI_ONLY" ? `${await portalAddress(project.slug)}${languagePrefix(code)}/help/${article.slug}` : null,
        behind,
        changes,
        mediaUrls: media,
        ai: aiEnabled(),
        wide: docHeadings(displayDoc(edited)).length >= 2,
        canManageLanguages: member?.role === "OWNER" || member?.role === "ADMIN",
      },
    };
  },
});

/**
 * The version's editor's Save: its draft saved against the `version` it was read at; with `publish`, published too,
 * keeping the team's edits behind the default language except the sections in `take` (the publish dialog's "take the new
 * translation"). One transaction (saveArticleVersionText): a refused step leaves none done. Its new token, for the form's
 * next save.
 */
export const saveArticleLanguageVersion = defineOperation({
  name: "articles.saveVersion",
  title: "Save an article's version in another language",
  summary: "Save, and with publish publish, an article's version in another language from its editor, in one go.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "team",
  errors: [409],
  input: z.object({
    slug: z.string().min(1).max(80),
    language: z.enum(LANGUAGE_CODES),
    title: z.string().optional(),
    content: z.unknown().optional(),
    version: z.string().min(1).max(200),
    publish: z.boolean(),
    take: z.array(z.string()).max(200),
  }),
  output: z.object({ version: z.string() }),
  run: async ({ projectId }, { slug, language: code, ...given }) => ({
    version: (await saveArticleVersionText(projectId, slug, code, { ...given, title: given.title || undefined, content: given.content })).version,
  }),
});
