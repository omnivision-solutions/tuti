import { isDeepStrictEqual } from "node:util";

import { type HtmlContent, htmlToContent, type LeftOut, type LeftOutReason, type MediaImporter } from "@tuti/content/html";
import { Prisma, prisma } from "@tuti/db";
import { articleLimit, isLanguage, planIncludes, type Language, LANGUAGE_CODES, LANGUAGES, languageLimit, MAX_ARTICLE_LENGTH } from "@tuti/shared";
import { atHelp, destinationKey, MAX_IMPORTED_REDIRECTS, MAX_REDIRECTS, portalPage, redirectFrom, redirectKey, reservedPath } from "@tuti/shared/portal-redirects";

import { recordRevision } from "./article-layers";
import { lostAfterMs, translationSource, versionPublished } from "./article-translation";
import { freeDocsSlug, freeLanguageSlug } from "./docs-slugs";
import type { ArticleVersion, FeaturebaseArticle, FeaturebaseCollection } from "./featurebase";
import { mediaImporter } from "./import-media";
import { IMPORT_SOURCES } from "./import-sources";
import { type LabelTranslations, labelSource } from "./label-translation";
import { adminMember, ALREADY_HERE, type ImportJob, loadAdmins, type StepPage, tally } from "./imports";
import { enqueue } from "./index";
import { portalAddress } from "./portal-address";
import { metaOf, sourceSections, versionSections } from "./translation-sections";

/**
 * The help center (docs/plan.md, Switching from Featurebase, I4), in two passes so links between articles resolve
 * whatever their order: first every collection (one page: the tree needs all of them) and every article, by name
 * only, as drafts, so nothing empty is served; then each article's content, a page at a time, published as it was
 * once it lands (within the plan's article limit; one only some people could see stays a draft). The record map says
 * whether an article's content landed, so a retried or repeated import fills in what's missing.
 */

type Tx = Prisma.TransactionClient;

/** Tuti's deepest collections (apps/web lib/collection-tree.ts MAX_COLLECTION_DEPTH): deeper ones fold into the one at this level. */
const MAX_DEPTH = 5;
/** Articles per page of content: each copies its images and files, so fewer than a list's 100 fit a page's time. */
const CONTENT_PAGE = 20;
/**
 * How long a page of content converts articles (copying their media) before it saves those it has and reads the same
 * page again for the rest: a page has 5 minutes (imports.ts), and reads Featurebase for up to 3. At least
 * one article a page, so it always gets on. Changeable for tests.
 */
/**
 * `mediaMs`: from the page's start, when every media copy is done or left out (mediaImporter's `deadline`), well inside
 * a page's 5 minutes: a video may take minutes to copy, and an article may hold several.
 */
export const contentBudget = { ms: 90_000, mediaMs: 240_000 };
/** An article's media past the page's media deadline (contentBudget.mediaMs): the article is left to the next run. */
class Later extends Error {}
/** A content page's cursor that reads the list's page at the cursor after it again (none: the first): `again:<cursor>`. */
const AGAIN = "again:";


export const DOCS_STEPS = [
  { name: "docs-collections", page: collectionsPage },
  { name: "docs-articles", page: articlesPage },
  { name: "docs-content", page: contentPage },
  { name: "docs-unreached", page: unreachedPage },
];

/** Articles checked against Featurebase a page at a time, once the content pass is done (unreachedPage): up to two reads each, within a page's read deadline. */
const UNREACHED_PAGE = 8;

/** Featurebase's predefined icons (Heroicons' names) that have an obvious Lucide one; the rest are left out. */
export const FEATUREBASE_ICONS: Record<string, string> = {
  AcademicCapIcon: "graduation-cap",
  BellIcon: "bell",
  BookOpenIcon: "book-open",
  BriefcaseIcon: "briefcase",
  CalendarIcon: "calendar",
  ChartBarIcon: "chart-column",
  ChatIcon: "message-circle",
  ChatAltIcon: "message-square",
  CheckCircleIcon: "circle-check",
  ClockIcon: "clock",
  CloudIcon: "cloud",
  CodeIcon: "code",
  CogIcon: "settings",
  CreditCardIcon: "credit-card",
  CurrencyDollarIcon: "circle-dollar-sign",
  DatabaseIcon: "database",
  DocumentTextIcon: "file-text",
  FlagIcon: "flag",
  FolderIcon: "folder",
  GiftIcon: "gift",
  GlobeAltIcon: "globe",
  HeartIcon: "heart",
  HomeIcon: "house",
  InformationCircleIcon: "info",
  KeyIcon: "key",
  LightBulbIcon: "lightbulb",
  LightningBoltIcon: "zap",
  LinkIcon: "link",
  LockClosedIcon: "lock",
  MailIcon: "mail",
  PhoneIcon: "phone",
  PhotographIcon: "image",
  PlusCircleIcon: "circle-plus",
  PuzzleIcon: "puzzle",
  QuestionMarkCircleIcon: "circle-help",
  SearchIcon: "search",
  ShieldCheckIcon: "shield-check",
  SparklesIcon: "sparkles",
  StarIcon: "star",
  SupportIcon: "life-buoy",
  TagIcon: "tag",
  TerminalIcon: "terminal",
  UserIcon: "user",
  UserGroupIcon: "users",
  UsersIcon: "users",
};

/** The help center's images, files and videos are counted apart from feedback's, so each part says its own. */
const DOCS_MEDIA = { image: "articleImages", file: "articleFiles", video: "articleVideos" } as const;

/** Why an image, file or video was left out, as the summary says it ("3 images that couldn't be fetched"). */
export const MEDIA_LEFT_OUT: Record<LeftOutReason, string> = {
  unsupported: "with nowhere to keep them",
  type: "of a type Tuti doesn't take",
  size: "over the size limit",
  quota: "past the project's media quota",
  unreachable: "that couldn't be fetched",
};

/** Media copies kept for each import's content step (by import), so a file in several articles is copied once. */
const mediaCaches = new Map<string, Parameters<typeof mediaImporter>[0]["cache"]>();

/** A date from Featurebase, if it's one. */
const dateOf = (value: string | null | undefined) => (value && !Number.isNaN(Date.parse(value)) ? new Date(value) : null);
/** Its slug without its id in front (Featurebase's `<id>-<name>`; another source's has none), Tuti's address for it where that's free. */
const slugOf = ({ id, slug }: { id: string; slug?: string | null }) => (slug?.startsWith(`${id}-`) ? slug.slice(id.length + 1) : (slug ?? "")).trim();
/** Featurebase's order (null: last), as Tuti's. */
const orderOf = (order: number | null | undefined) => (Number.isFinite(order) ? Math.min(Math.max(Math.round(order!), 0), 1_000_000) : 1_000_000);

/**
 * What the project's imports from this source made of `kind` (collection, article), by Featurebase id (or, `…-ref`,
 * by its `ref`): those whose row is still there (a deleted article is there till it's purged, `deleted`), with its address.
 */
async function recorded(db: Tx, job: ImportJob, kind: RecordKind, externalIds?: string[]) {
  const records = await db.importedRecord.findMany({
    where: { projectId: job.projectId, source: job.source, kind, ...(externalIds && { externalId: { in: externalIds } }) },
    select: { id: true, externalId: true, localId: true, contentLanded: true, madeTitle: true, countedIn: true },
  });
  const where = { id: { in: records.map((record) => record.localId) } };
  const rows = new Map<string, { id: string; slug: string; deleted: boolean; createdById: string | null; title?: string; saved?: boolean }>(
    kind.startsWith("collection")
      ? (await db.collection.findMany({ where, select: { id: true, slug: true } })).map((row) => [row.id, { ...row, deleted: false, createdById: null }] as const)
      : await articleRows(db, records.map((record) => record.localId)),
  );
  return new Map(records.filter((record) => rows.has(record.localId)).map((record) => [record.externalId, { record: record.id, landed: record.contentLanded, madeTitle: record.madeTitle, countedIn: record.countedIn, ...rows.get(record.localId)! }]));
}

/**
 * Imported articles' rows, with whether one has text or unpublished changes (`saved`). With its title, that says if the
 * team saved it since it was made empty (teamSaved).
 */
async function articleRows(db: Tx, ids: string[]) {
  const rows = await db.article.findMany({ where: { id: { in: ids } }, select: { id: true, slug: true, title: true, deletedAt: true, createdById: true } });
  const saved = await db.article.findMany({ where: { id: { in: ids }, OR: [{ content: { not: Prisma.DbNull } }, { changes: { isNot: null } }] }, select: { id: true } });
  return rows.map(({ deletedAt, ...row }) => [row.id, { ...row, deleted: deletedAt !== null, saved: saved.some((s) => s.id === row.id) }] as const);
}

/** Keywords as an article keeps them: up to 20, each up to 60 characters, once each. */
const keywordsOf = (words: string[]) => [...new Set(words.map((word) => word.trim().slice(0, 60)).filter(Boolean))].slice(0, 20);

/** An article's title as the import gives it. */
const titleOf = (version: { title?: string | null }) => version.title?.trim().slice(0, 120) || "Untitled";

/**
 * Whether the team saved an imported article since it was made empty: the team's now, never written over. A save gives
 * it text or unpublished changes, or a title of its own (a title-only save writes it straight to the article), told
 * from the title the import made it with (`madeTitle`), so a rename in Featurebase meanwhile isn't taken for one. The
 * import's content pass changes none of what it made but those (its collection and order stay), and restoring an empty
 * one from the trash keeps its title.
 */
const teamSaved = (local: { saved?: boolean; title?: string; madeTitle?: string | null }) =>
  Boolean(local.saved) || (local.madeTitle != null && local.title !== undefined && local.title !== local.madeTitle);

type RecordKind = "collection" | "article" | "collection-ref" | "article-ref" | "translation-ref";

/** Saves what `kind` records became here; one whose row was deleted since is replaced. */
async function remember(tx: Tx, job: ImportJob, kind: RecordKind, made: { externalId: string; localId: string; madeTitle?: string }[]) {
  const where = { projectId: job.projectId, source: job.source, kind };
  await tx.importedRecord.deleteMany({ where: { ...where, externalId: { in: made.map((record) => record.externalId) } } });
  await tx.importedRecord.createMany({ data: made.map((record) => ({ ...where, ...record })) });
}

/**
 * Collections, all in one page (a child may come before its parent): each in its parent, up to Tuti's five levels;
 * deeper ones aren't made, and what's in them goes into their fifth-level ancestor. Top-level ones go into the docs'
 * first tab (as tabFor does), each after what's there, siblings in Featurebase's order.
 */
async function collectionsPage(job: ImportJob): Promise<StepPage> {
  // A source that crawls finds its pages first, a page of this step at a time, its progress kept on the import.
  const found = job.read.find ? await job.read.find() : null;
  const keep = (tx: Tx) => found && tx.dataImport.update({ where: { id: job.id }, data: { sourceState: found.state as Prisma.InputJsonValue } });
  if (found && !found.done) {
    return { next: `find:${found.progress}`, save: async (tx) => void (await keep(tx)), waitMs: found.waitMs };
  }
  let page = await job.read.collections!(null);
  const all = [...page.items];
  while (page.next) {
    page = await job.read.collections!(page.next);
    all.push(...page.items);
  }
  const byId = new Map(all.map((collection) => [collection.id, collection]));
  // Each one and the ones it's in, up to the top (a parent Featurebase didn't list, or a loop, ends it).
  const chains = all.map((collection) => {
    const chain = [collection];
    for (let up = byId.get(collection.parentId ?? ""); up && !chain.includes(up); up = byId.get(up.parentId ?? "")) {
      chain.push(up);
    }
    return chain;
  });
  // Parents first; siblings in their order.
  chains.sort((a, b) => a.length - b.length || orderOf(a[0]!.order) - orderOf(b[0]!.order) || (a[0]!.name ?? "").localeCompare(b[0]!.name ?? ""));

  return {
    next: null,
    save: async (tx) => {
      await keep(tx);
      const known = await recorded(tx, job, "collection");
      const { language } = await tx.project.findUniqueOrThrow({ where: { id: job.projectId }, select: { language: true } });
      const firstTab = await tx.docsTab.findFirst({ where: { projectId: job.projectId }, orderBy: [{ order: "asc" }, { name: "asc" }], select: { id: true } });
      const local = new Map([...known].map(([id, row]) => [id, row.id]));
      const made: { externalId: string; localId: string }[] = [];
      const nextOrder = new Map<string | null, number>();
      for (const chain of chains) {
        const collection = chain[0]!;
        if (chain.length > MAX_DEPTH) {
          tally(job.counts, "collections", "more than five levels deep (what was in them is in the fifth level)");
          const into = local.get(chain[chain.length - MAX_DEPTH]!.id);
          if (into && !known.has(collection.id)) {
            made.push({ externalId: collection.id, localId: into });
            local.set(collection.id, into);
          }
          continue;
        }
        if (known.has(collection.id)) {
          tally(job.counts, "collections", ALREADY_HERE);
          continue;
        }
        tally(job.counts, "collections", null);
        const parentId = (chain[1] && local.get(chain[1].id)) ?? null;
        const tabId = parentId === null ? (firstTab?.id ?? null) : null;
        if (!nextOrder.has(parentId)) {
          const last = await tx.collection.aggregate({ where: { projectId: job.projectId, parentId, ...(parentId === null && { tabId }) }, _max: { order: true } });
          nextOrder.set(parentId, (last._max.order ?? -1) + 1);
        }
        const order = nextOrder.get(parentId)!;
        nextOrder.set(parentId, order + 1);
        const name = collection.name?.trim().slice(0, 60) || "Untitled";
        const description = collection.description?.trim().slice(0, 300) ?? "";
        // A Lucide name (another source's): one the installed Lucide doesn't have draws nothing, as the schema allows.
        const icon = collection.icon?.type === "predefined" ? FEATUREBASE_ICONS[collection.icon.value] : collection.icon?.type === "lucide" ? collection.icon.value : undefined;
        const { id } = await tx.collection.create({
          data: {
            projectId: job.projectId,
            parentId,
            tabId,
            slug: await freeDocsSlug(tx, job.projectId, slugOf(collection) || name, "collection"),
            name,
            description,
            icon: icon ?? null,
            translations: labelVersions(collection, name, description, language) as Prisma.InputJsonValue,
            order,
            createdAt: dateOf(collection.createdAt) ?? new Date(),
          },
          select: { id: true },
        });
        made.push({ externalId: collection.id, localId: id });
        local.set(collection.id, id);
      }
      await remember(tx, job, "collection", made);
      await remember(tx, job, "collection-ref", refs(made, byId));
    },
  };
}

/**
 * A collection's name and description in the source's other languages, as translations the team wrote (never made again
 * by the translate job): in the languages Tuti offers, but the portal's default.
 */
function labelVersions(collection: FeaturebaseCollection, name: string, description: string, language: string): LabelTranslations {
  const source = labelSource(name, description);
  return Object.fromEntries(
    (collection.versions ?? []).flatMap((version) => {
      const code = offeredLanguage(version.locale);
      const there = version.name?.trim().slice(0, 60);
      return code && code !== language && there ? [[code, { name: there, description: version.description?.trim().slice(0, 300) ?? "", auto: false, source }]] : [];
    }),
  );
}

/**
 * Makes articles not made yet, empty, as drafts, in their collection (folded ones' in the fifth level's), by their
 * author (a team member or a placeholder: adminMember), with their description and date; their address is
 * Featurebase's where that's free, else from their title.
 */
async function makeArticles(tx: Tx, job: ImportJob, articles: FeaturebaseArticle[]) {
  const known = await recorded(tx, job, "article", articles.map((article) => article.id));
  const fresh = [...new Map(articles.filter((article) => !known.has(article.id)).map((article) => [article.id, article])).values()];
  if (fresh.length === 0) {
    return;
  }
  const collections = await recorded(tx, job, "collection", fresh.flatMap((article) => (article.parentId ? [article.parentId] : [])));
  const made: { externalId: string; localId: string; madeTitle: string }[] = [];
  for (const article of fresh) {
    const title = titleOf(article);
    const author = article.author?.authorId ? await adminMember(tx, job, article.author.authorId, { name: article.author.name }) : null;
    const slug = await freeDocsSlug(tx, job.projectId, slugOf(article) || title, "article");
    const { id } = await tx.article.create({
      data: {
        projectId: job.projectId,
        title,
        slug,
        description: article.description?.trim().slice(0, 300) ?? "",
        collectionId: collections.get(article.parentId ?? "")?.id ?? null,
        order: orderOf(article.order),
        noindex: article.noindex ?? false,
        listing: article.unlisted ? "UNLISTED" : "EVERYWHERE",
        createdById: author?.userId ?? null,
        createdAt: dateOf(article.createdAt) ?? new Date(),
      },
      select: { id: true },
    });
    made.push({ externalId: article.id, localId: id, madeTitle: title });
    await keepOldAddress(tx, job, article.id, slug);
  }
  await remember(tx, job, "article", made);
  await remember(tx, job, "article-ref", refs(made, new Map(fresh.map((article) => [article.id, article]))));
}

/**
 * A crawled help center's article's old path (a source whose ids are its pages' addresses), redirected to its new page
 * (Settings → Address → Redirects), so once the old domain points at the portal, links to it still land. Up to the
 * portal's MAX_REDIRECTS; never a path that has a rule, is a rule's destination, or may be one of the portal's own pages.
 * A rule from `to` itself is no chain: that's this article's page, which hides the rule once it's published (the proxy serves the page).
 */
async function keepOldAddress(tx: Tx, job: ImportJob, address: string, slug: string) {
  if (IMPORT_SOURCES[job.source].credential !== "url") {
    return;
  }
  const from = redirectFrom(address);
  const to = `/help/${slug}`;
  // Not a path a rule can have (the home, the portal's own), or the same address as before (at /docs, which goes on to /help by itself).
  if ("error" in from || atHelp(from.from) === redirectKey(to)) {
    return;
  }
  const rules = await tx.portalRedirect.findMany({ where: { projectId: job.projectId }, select: { from: true, to: true } });
  // One of the portal's own pages (another article's or a collection's /help/<slug>, its changelog, …): never hidden.
  if (portalPage(from.from)) {
    tally(job.counts, "notRedirected", "taken by the portal's own pages (not redirected)");
  } else if (rules.some((rule) => rule.from === from.from || destinationKey(atHelp(rule.to)) === from.from)) {
    tally(job.counts, "notRedirected", "already part of another redirect (not redirected)");
  } else if (rules.length >= MAX_REDIRECTS) {
    tally(job.counts, "notRedirected", `past the portal's ${MAX_REDIRECTS} redirects (not redirected)`);
  } else {
    await tx.portalRedirect.create({ data: { projectId: job.projectId, from: from.from, to } });
    tally(job.counts, "oldAddresses", null);
  }
}

/**
 * An API import's article's public addresses, each language's (docs/plan.md L19), as imported redirects to its page here
 * in that language (`/de/help/<slug>`; the source's default language's to no prefix): exact rules apart from the team's,
 * up to MAX_IMPORTED_REDIRECTS a project. Never a path of the portal's own pages, one with the team's rule or one an
 * import keeps already; those not redirected are counted.
 */
async function keepImportedAddresses(tx: Tx, job: ImportJob, addresses: { address: string; to: string }[]) {
  let kept: number | undefined;
  let references: Set<string> | undefined;
  for (const { address, to } of addresses) {
    const from = redirectFrom(address);
    if ("error" in from || atHelp(from.from) === redirectKey(to)) {
      continue;
    }
    // One cut off mid-escape (/docs/100%/refunds): the portal answers 404 to it before any rule (proxy.ts), so none is kept.
    if (!decodes(from.from)) {
      tally(job.counts, "notRedirected", "with a broken % escape (not redirected)");
      continue;
    }
    const where = { projectId_from: { projectId: job.projectId, from: from.from } };
    // Kept by an earlier import already.
    if (await tx.importedRedirect.findUnique({ where, select: { id: true } })) {
      continue;
    }
    const taken = await tx.portalRedirect.findUnique({ where, select: { id: true } });
    kept ??= await tx.importedRedirect.count({ where: { projectId: job.projectId } });
    // As proxy.ts sees it: without a language's prefix, the portal's home, one of its pages or its own addresses.
    const prefix = /^\/([^/]+)/.exec(from.from)?.[1];
    const bare = prefix && LANGUAGE_CODES.some((code) => code.toLowerCase() === prefix) ? from.from.slice(prefix.length + 1) || "/" : from.from;
    // An API operation's page too (/help/<reference>/<operation>).
    const reference = /^\/help\/([^/]+)\/[^/]+$/.exec(bare)?.[1];
    references ??= reference ? new Set((await tx.apiReference.findMany({ where: { projectId: job.projectId }, select: { slug: true } })).map((row) => row.slug)) : undefined;
    const operation = !!reference && !!references?.has(decodeURIComponent(reference));
    if (bare === "/" || portalPage(bare) || reservedPath(bare) || operation) {
      tally(job.counts, "notRedirected", "taken by the portal's own pages (not redirected)");
    } else if (taken) {
      tally(job.counts, "notRedirected", "already part of another redirect (not redirected)");
    } else if (kept >= MAX_IMPORTED_REDIRECTS) {
      tally(job.counts, "notRedirected", `past the portal's ${MAX_IMPORTED_REDIRECTS.toLocaleString("en")} imported redirects (not redirected)`);
    } else {
      await tx.importedRedirect.create({ data: { projectId: job.projectId, from: from.from, to } });
      kept++;
      tally(job.counts, "oldAddresses", null);
    }
  }
}

/** Whether a path decodes (no escape cut off: "/users/50%" doesn't). */
function decodes(path: string) {
  try {
    decodeURIComponent(path);
    return true;
  } catch {
    return false;
  }
}

/** Pass 1's articles: every one (drafts too), made empty, a page at a time. */
async function articlesPage(job: ImportJob, cursor: string | null): Promise<StepPage> {
  const { items, next } = await job.read.articles!(cursor);
  await loadAdmins(job);
  return { next, save: (tx) => makeArticles(tx, job, items) };
}

/** The `…-ref` records of what was made from records that have a `ref` (their public address's id, when not theirs). */
const refs = (made: { externalId: string; localId: string }[], byId: Map<string, { ref?: string | null }>) =>
  made.flatMap(({ externalId, localId }) => {
    const ref = byId.get(externalId)?.ref;
    return ref ? [{ externalId: ref, localId }] : [];
  });

/**
 * Where links to the source's articles and collections go now (on any host, as its docsLink reads their path: Featurebase's
 * and Intercom's by id, Ferndesk's by its short id): one whose id or ref came across, to that page on the portal.
 */
async function linksTo(job: ImportJob, portal: string, html: string[]): Promise<(href: string) => string | null> {
  const parse = IMPORT_SOURCES[job.source].docsLink;
  const hosts = parse && job.read.docsHosts ? await job.read.docsHosts() : new Set<string>();
  const target = (href: string) => {
    try {
      const url = new URL(href, "https://source.invalid");
      return parse?.(url.pathname, url, hosts) ?? null;
    } catch {
      return null;
    }
  };
  // Only the pages the HTML's links name, not every page the import made.
  const links = [...html.join("\n").matchAll(/href\s*=\s*["']([^"']+)["']/gi)].flatMap((match) => target(match[1]!) ?? []);
  const lookup = async (kind: "article" | "collection"): Promise<Awaited<ReturnType<typeof recorded>>> => {
    const named = links.filter((link) => (link.kind ?? kind) === kind).map((link) => link.ref);
    if (named.length === 0) {
      return new Map();
    }
    const [byId, byRef] = await Promise.all([recorded(prisma, job, kind, named), recorded(prisma, job, `${kind}-ref`, named)]);
    return new Map([...byId, ...byRef]);
  };
  // A translation's link, by its language and slug there (translationRef), to that version here: one saved by an earlier
  // page. One not saved yet (or not brought) to the article of that slug in the project's language, else to the same path on the portal (/de/help/articles/<slug>), where its version's
  // imported redirect (keepImportedAddresses, by that path) sends it on. ponytail: a link spelt unlike its version's address
  // (a trailing slash, `.md`) misses that redirect; link translations in a pass after the content if teams need it.
  // One in the project's own language is its article's, found as any other (it has no translation of that language).
  const own = links.some((link) => link.language) ? (await prisma.project.findUniqueOrThrow({ where: { id: job.projectId }, select: { language: true } })).language : null;
  const translationKey = (link: { kind?: string; ref: string; language?: string } | null) => {
    const code = link?.language && link.kind !== "collection" ? offeredLanguage(link.language) : null;
    return code && code !== own && translationRef(code, link!.ref);
  };
  const keys = links.flatMap((link) => translationKey(link) || []);
  const records = keys.length > 0 ? await prisma.importedRecord.findMany({ where: { projectId: job.projectId, source: job.source, kind: "translation-ref", externalId: { in: keys } }, select: { externalId: true, localId: true } }) : [];
  const versions =
    records.length > 0
      ? await prisma.articleTranslation.findMany({
          where: { id: { in: records.map((record) => record.localId) }, article: { deletedAt: null } },
          select: { id: true, language: true, slug: true, article: { select: { slug: true } } },
        })
      : [];
  const translations = new Map(records.flatMap((record) => versions.filter((row) => row.id === record.localId).map((row) => [record.externalId, row] as const)));
  const [articles, collections] = await Promise.all([lookup("article"), lookup("collection")]);
  return (href) => {
    const link = target(href);
    const key = translationKey(link);
    const version = key && translations.get(key);
    if (version) {
      return `${portal}/${version.language.toLowerCase()}/help/${version.slug ?? version.article.slug}`;
    }
    const page = link && ((link.kind !== "collection" && articles.get(link.ref)) || (link.kind !== "article" && collections.get(link.ref)));
    if (page && !page.deleted) {
      return `${portal}/help/${page.slug}`;
    }
    // A version not here yet, whose slug isn't an article's: its old path on the portal, as it was written.
    if (key) {
      const url = new URL(href, "https://source.invalid");
      return `${portal}${url.pathname}${url.search}${url.hash}`;
    }
    return null;
  };
}

/** A translation's record key: its language here and its slug in the source. */
const translationRef = (code: Language, slug: string) => `${code}:${slug}`;

/** Its unpublished draft, for one Featurebase says has changes; null when there's none after all. */
async function draftOf(job: ImportJob, article: FeaturebaseArticle): Promise<FeaturebaseArticle | null> {
  if (!article.isPublished || !article.isDraftDiffersFromLive) {
    return null;
  }
  return job.read.articleDraft!(article.id);
}

type Text = { title: string; content: HtmlContent };

/** A source's language code as one Tuti offers (`pt-br` → pt-BR, `de-DE` → de), or null for one it doesn't. */
export function offeredLanguage(said: string): Language | null {
  const lower = said.trim().toLowerCase().replace("_", "-");
  const match = (wanted: string) => LANGUAGE_CODES.find((code) => code.toLowerCase() === wanted) ?? null;
  return match(lower) ?? match(lower.split("-")[0]!);
}

/**
 * Whether the project has `code` among its other languages, adding it (offline, Manual for new pages, translating nothing)
 * where its plan's limit allows: null when it has it now, else the plan's limit. Under the page's lock.
 */
async function haveLanguage(tx: Tx, projectId: string, plan: Parameters<typeof languageLimit>[0], code: Language): Promise<number | null> {
  const others = (await tx.projectLanguage.findMany({ where: { projectId }, select: { code: true, createdAt: true } })).filter((row) => isLanguage(row.code));
  if (others.some((row) => row.code === code)) {
    return null;
  }
  const limit = languageLimit(plan);
  if (limit !== null && 1 + others.length >= limit) {
    return limit;
  }
  // After every language already there, as Settings adds one.
  const latest = Math.max(0, ...others.map((row) => row.createdAt.getTime() + 1));
  await tx.projectLanguage.create({ data: { projectId, code, automatic: false, createdAt: new Date(Math.max(Date.now(), latest)) } });
  return null;
}

/** An article's version in another language, converted (or why it can't come); null: not converted, as it can't come. */
type VersionText = { version: ArticleVersion; text: Text | { error: string } | null };

/**
 * Which of the source's languages a page's versions may come in, read before converting them (no lock held), so a version
 * that can't come never copies its media: one Tuti offers, not the portal's default, that the project has or that fits
 * the plan's limit (the save checks again, under the lock).
 */
async function versionLanguages(projectId: string) {
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { plan: true, language: true, languages: { select: { code: true } } } });
  const have = new Set(project.languages.map((row) => row.code).filter(isLanguage));
  const limit = languageLimit(project.plan);
  let room = limit === null ? Infinity : limit - 1 - have.size;
  return (locale: string) => {
    const code = offeredLanguage(locale);
    if (!code || code === project.language) {
      return false;
    }
    if (!have.has(code) && room > 0) {
      have.add(code);
      room--;
    }
    return have.has(code);
  };
}

/**
 * An imported article's versions in the source's other languages (docs/plan.md L19), as translations the team writes (Keep
 * up to date off), each with the source's slug in its language where it's free: published with the article, else its
 * draft. A language the project hasn't got is added where the plan allows; the rest are counted, not brought. Returns the
 * versions published, to make searchable once saved.
 */
async function saveVersions(
  tx: Tx,
  project: { id: string; plan: Parameters<typeof languageLimit>[0]; language: string },
  article: { id: string; externalId: string; slug: string; published: boolean; at: Date },
  versions: VersionText[],
  count: (kind: string, reason: string | null) => void,
) {
  const published: { id: string; marker: Date }[] = [];
  // The media left out of those brought (counted with the article's).
  const leftOut: LeftOut[] = [];
  // Each version's public address and its page here: in its language where it came, else the default language's.
  const addresses: { address: string; to: string }[] = [];
  const keep = (version: ArticleVersion, to: string) => version.url && addresses.push({ address: version.url, to });
  // Each version here by its slug in the source (translationRef), so links to it come to it.
  // Once a key: two locales can be one language here (es, es-MX) with one slug; the first's stays.
  const refs = new Map<string, string>();
  const ref = (version: ArticleVersion, code: Language, localId: string) => {
    const key = version.slug && translationRef(code, version.slug);
    if (key && !refs.has(key)) {
      refs.set(key, localId);
    }
  };
  if (versions.length === 0) {
    return { published, leftOut, addresses, refs };
  }
  const row = await tx.article.findUniqueOrThrow({ where: { id: article.id }, select: { title: true, description: true, keywords: true, body: true, content: true } });
  const source = translationSource(row);
  const parts = sourceSections(source.text);
  for (const { version, text } of versions) {
    const code = offeredLanguage(version.locale);
    const inDefault = `/help/${article.slug}`;
    if (!code) {
      count("translations", `in ${version.locale}, a language Tuti doesn't offer (not brought)`);
      keep(version, inDefault);
      continue;
    }
    const name = LANGUAGES[code].name;
    if (code === project.language) {
      count("translations", `in ${name}, the portal's default language (not brought)`);
      keep(version, inDefault);
      continue;
    }
    if (text && "error" in text) {
      count("translations", `${text.error} (not brought)`);
      keep(version, inDefault);
      continue;
    }
    const there = await tx.articleTranslation.findUnique({ where: { articleId_language: { articleId: article.id, language: code } }, select: { id: true, slug: true } });
    if (there) {
      count("translations", ALREADY_HERE);
      ref(version, code, there.id);
      keep(version, `/${code.toLowerCase()}/help/${there.slug ?? article.slug}`);
      continue;
    }
    // Not converted: past the plan's limit when the page was read (`limit`, null only were it raised since).
    const limit = text ? await haveLanguage(tx, project.id, project.plan, code) : languageLimit(project.plan);
    if (!text || limit !== null) {
      count("translations", `in ${name}, past the plan's ${limit === null ? "languages" : limit === 1 ? "1 language" : `${limit} languages`} (not brought)`);
      keep(version, inDefault);
      continue;
    }
    count("translations", null);
    leftOut.push(...text.content.leftOut);
    const doc = text.content.doc;
    const sections = metaOf(versionSections(doc, null, parts)) as Prisma.InputJsonValue;
    const description = version.description?.trim().slice(0, 300) ?? "";
    const live = article.published && !version.draft;
    // Published with the article (unless it's a draft in the source's language); else its draft, which the team publishes once the article is. Its address either way:
    // the source's slug in its language where it's free (an import's redirects point at it).
    // Made searchable once saved; a marker as a publish's, so the retry job does it if that's lost.
    const marker = new Date(Date.now() + lostAfterMs());
    const { id } = await tx.articleTranslation.create({
      data: {
        articleId: article.id,
        projectId: project.id,
        language: code,
        automatic: false,
        description,
        ...(live
          ? { title: text.title, content: doc, body: text.content.text, sections, sourceHash: source.hash, publishedAt: article.at, retryAt: marker, tries: 1 }
          : { draft: { title: text.title, titleEdited: true, content: doc, sections } as Prisma.InputJsonValue }),
      },
      select: { id: true },
    });
    const wanted = slugOf({ id: article.externalId, slug: version.slug });
    const slug = await freeLanguageSlug(tx, project.id, code, wanted || text.title, { id, articleId: article.id, slug: null }, article.slug);
    await tx.articleTranslation.update({ where: { id }, data: { slug, customSlug: Boolean(wanted) } });
    keep(version, `/${code.toLowerCase()}/help/${slug}`);
    ref(version, code, id);
    if (!live) {
      continue;
    }
    published.push({ id, marker });
  }
  return { published, leftOut, addresses, refs };
}

/**
 * Pass 2: a page of articles' content (those whose content hasn't landed), their media copied and links pointed at
 * their new pages first, outside the lock. Each is published as it was in Featurebase (dated when it was last
 * updated there), within the plan's article limit; one only some people could see, or past the limit, stays a draft.
 * One published with a draft that differs keeps the draft as its unpublished changes (a draft here takes the draft's
 * text: the newest). Published ones are indexed for search once the page is saved.
 */
async function contentPage(job: ImportJob, cursor: string | null): Promise<StepPage> {
  const started = Date.now();
  const listCursor = cursor?.startsWith(AGAIN) ? cursor.slice(AGAIN.length) || null : cursor;
  const { items, next: listNext } = await job.read.articles!(listCursor, CONTENT_PAGE);
  await loadAdmins(job);
  const known = await recorded(prisma, job, "article", items.map((article) => article.id));
  // Not yet landed, and not decided by this import already (one gone when a run of it read it: a later import reads it again).
  const todo = items.filter((article) => {
    const local = known.get(article.id);
    return !local || (!local.landed && !local.deleted && !teamSaved(local) && local.countedIn !== job.id);
  });
  const portal = todo.length > 0 ? await portalAddress((await prisma.project.findUniqueOrThrow({ where: { id: job.projectId }, select: { slug: true } })).slug) : "";
  // Those of imports that ended without their last page (failed, or failed as stale) go.
  const running = await prisma.dataImport.findMany({ where: { id: { in: [...mediaCaches.keys()] }, state: "RUNNING" }, select: { id: true } });
  [...mediaCaches.keys()].filter((id) => !running.some((row) => row.id === id)).forEach((id) => mediaCaches.delete(id));
  const cache = mediaCaches.get(job.id) ?? new Map();
  mediaCaches.set(job.id, cache);
  // Copies are the import's starter's uploads (someone who left since: none copied), each done by the media deadline or
  // left out. Past it, an article that isn't the run's first is left whole to the next run (Later), which reads it first
  // and copies its media with time of its own; the first leaves out what didn't make it, so a run always gets on.
  const deadline = started + contentBudget.mediaMs;
  const versionComes = todo.length > 0 ? await versionLanguages(job.projectId) : () => false;
  const copies = job.startedById ? mediaImporter({ projectId: job.projectId, uploaderId: job.startedById, cache, deadline }) : undefined;
  const late = () => texts.length > 0 && Date.now() >= deadline;
  const media: MediaImporter | undefined =
    copies &&
    (async (source) => {
      if (late()) {
        throw new Later();
      }
      const copied = await copies(source);
      // Cut off (not remembered), or copied (remembered: the next run has it at once).
      if (late()) {
        throw new Later();
      }
      return copied;
    });
  // `draftLost`: why its unpublished changes didn't come (the published version did), said in the summary.
  // `drafted`: it has a draft that differs, not converted (the team asked for drafts: only its published text is kept).
  const texts: { article: FeaturebaseArticle; live: Text | { error: string }; draft: Text | null; draftLost: string | null; drafted: boolean; versions: VersionText[]; keywords?: string[] | null }[] = [];
  // How many of `todo` this run got to (one a source no longer has too): the page is read again for the rest.
  let reached = 0;
  // How long the source asked to be left, when it did after this page had work to save (StepPage's `waitMs`).
  let waitMs: number | undefined;
  // Those the source no longer has (its `article` reader's null), decided in this run: counted as gone and marked
  // counted by this import (not landed), so a page read again doesn't fetch them again, but a later import does (a
  // page that was refused for a while, by a firewall or a redeploy, isn't an empty draft for good).
  const gone = new Set<FeaturebaseArticle>();
  for (const item of todo) {
    // Out of time once it decided something (an article brought across, or one gone: decided ones are saved, so a run of
    // slow gone pages stops here and goes on next, rather than reaching the read deadline).
    if ((texts.length > 0 || gone.size > 0) && Date.now() - started > contentBudget.ms) {
      break;
    }
    // A source whose list is only addresses reads each article now, so one done before is never fetched again. One
    // failing for a while stops the page here (read again next), once this run brought one across; with none brought
    // (a gone one before it doesn't count: it's reached again next run) it fails the step, so a source that keeps
    // failing fails the import, never reads the page again forever.
    let article = item;
    if (job.read.article) {
      let read: FeaturebaseArticle | null;
      try {
        read = await job.read.article(item);
      } catch (error) {
        // A run that decided something (an article brought across, or gone) stops here and saves it, read again next
        // (`again:`): its work is never thrown away. Out of time (`late`, a short pause that doesn't fit what's left)
        // ends the run too, with nothing to save: the next has its own time. Otherwise, with nothing to save, the step
        // fails: a source that keeps failing, or one asking to be left longer than a step waits (`wait`, its message
        // saying when to start again), ends the import, and a re-import brings only what's new.
        if (texts.length > 0 || gone.size > 0 || (error as { reason?: unknown }).reason === "late") {
          // Asked to be left a while (`wait`): the import waits that out before the next page, never asking again at once.
          const { reason, retryAfterMs } = error as { reason?: unknown; retryAfterMs?: unknown };
          waitMs = reason === "wait" && typeof retryAfterMs === "number" ? retryAfterMs : undefined;
          break;
        }
        throw error;
      }
      if (!read) {
        gone.add(item);
        reached++;
        continue;
      }
      article = read;
    }
    reached++;
    // Its draft is read first, while the page is within its time (contentBudget): converting copies media, which
    // Featurebase's read deadline (import-step's PAGE_READ_MS) doesn't wait for.
    const draftVersion = await draftOf(job, article);
    // Its other languages (docs/plan.md L19), read here too where the list doesn't carry them.
    const sourceVersions = article.versions ?? (job.read.articleVersions ? await job.read.articleVersions(article) : []);
    const link = await linksTo(job, portal, [article.body ?? "", draftVersion?.body ?? "", ...sourceVersions.map((version) => version.body ?? "")]);
    // `error`: why it's left out, as the summary says it (the article stays an empty draft).
    const convert = async (version: FeaturebaseArticle): Promise<Text | { error: string }> => {
      const content = await htmlToContent("article", version.body ?? "", { media, link });
      if ("error" in content) {
        return { error: "whose content couldn't be read" };
      }
      // Past what an article may have (its saves are refused): none of it, rather than part.
      if (content.text.length > MAX_ARTICLE_LENGTH) {
        return { error: `longer than ${MAX_ARTICLE_LENGTH.toLocaleString("en")} characters, Tuti's most` };
      }
      return { title: titleOf(version), content };
    };
    let live: Text | { error: string };
    let draft: Text | { error: string } | null;
    const versions: VersionText[] = [];
    try {
      live = await convert(article);
      // Brought as a draft of its published text, its draft isn't converted: its media would be copied for nothing, using up the quota.
      draft = draftVersion && job.publishArticles && !("error" in live) ? await convert(draftVersion) : null;
      for (const version of "error" in live ? [] : sourceVersions) {
        versions.push({ version, text: versionComes(version.locale) ? await convert({ id: article.id, title: version.title, body: version.body }) : null });
      }
    } catch (error) {
      // Past the media deadline: this article is the next run's first (not reached in this one).
      if (error instanceof Later) {
        reached--;
        break;
      }
      throw error;
    }
    const differs = draft && !("error" in draft) && !("error" in live) && !isDeepStrictEqual([draft.title, draft.content.doc], [live.title, live.content.doc]);
    texts.push({ article: item, live, draft: differs ? (draft as Text) : null, draftLost: draft && "error" in draft ? draft.error : null, drafted: Boolean(draftVersion) && !job.publishArticles && (draftVersion!.title !== article.title || draftVersion!.body !== article.body), versions, keywords: article.keywords });
  }
  const next = reached < todo.length ? `${AGAIN}${listCursor ?? ""}` : listNext;
  if (!next) {
    mediaCaches.delete(job.id);
  }

  let published: string[] = [];
  let publishedVersions: { id: string; marker: Date }[] = [];
  return {
    next,
    waitMs,
    save: async (tx) => {
      published = [];
      publishedVersions = [];
      await makeArticles(tx, job, items);
      const locals = await recorded(tx, job, "article", items.map((article) => article.id));
      const { plan, language } = await tx.project.findUniqueOrThrow({ where: { id: job.projectId }, select: { plan: true, language: true } });
      const limit = articleLimit(plan);
      let room = limit === null ? Infinity : limit - (await tx.article.count({ where: { projectId: job.projectId, publishedAt: { not: null }, deletedAt: null } }));
      const countedRecords: string[] = [];
      const landedRecords: string[] = [];
      for (const article of items) {
        const local = locals.get(article.id);
        const text = texts.find((t) => t.article === article);
        // Not converted for want of time: the page read again does it.
        if (!local || (!text && todo.includes(article) && !gone.has(article))) {
          continue;
        }
        // What becomes of it is counted once an import, by the run that first decides it (whichever page it's on, read
        // again or not), which marks it so in the same save.
        const first = local.countedIn !== job.id;
        const count = (kind: string, reason: string | null) => first && tally(job.counts, kind, reason);
        // Marked after the loop, all at once.
        const decided = ({ contentLanded = false } = {}) => {
          countedRecords.push(local.record);
          if (contentLanded) {
            landedRecords.push(local.record);
          }
        };
        // Gone from the source (or refused) as this run read it: an empty draft, decided for this import (not landed:
        // a later import reads it again).
        if (gone.has(article)) {
          count("articles", `gone from ${IMPORT_SOURCES[job.source].name} (left as empty drafts)`);
          decided();
          continue;
        }
        // Deleted here before its content landed: left deleted and not landed, so if it's restored, a later import fills it in.
        if (local.deleted && !local.landed) {
          count("articles", "deleted here since");
          decided();
          continue;
        }
        // Landed before (or by a run of this page that got in first), deleted here since it landed, or saved by the team
        // since it was made empty (an import that stopped between its passes, started again): as it is. The team's
        // isn't marked landed: nothing of Featurebase's landed; it's told as theirs by its title and text each time.
        if (!local.landed && !local.deleted && teamSaved(local)) {
          count("articles", "edited here before their text came, so left as they are");
          decided();
          continue;
        }
        if (local.landed || local.deleted || !text) {
          count("articles", ALREADY_HERE);
          decided();
          continue;
        }
        decided({ contentLanded: true });
        if ("error" in text.live) {
          count("articles", `${text.live.error} (they're empty drafts)`);
          continue;
        }
        // Only the team's: published for the team (reader groups, none of them) where the plan has groups, else a draft.
        const forTeam = Boolean(article.teamOnly) && planIncludes(plan, "privatePortal");
        const everyone = isDeepStrictEqual(article.visibleBy ?? ["everyone"], ["everyone"]) && (!article.teamOnly || forTeam);
        const wasPublished = article.isPublished ?? article.state === "live";
        // The team asked for drafts (a source that can't say who may read each one): they publish them once they've checked.
        const held = wasPublished && everyone && !job.publishArticles;
        const publish = wasPublished && everyone && !held && room > 0;
        count(wasPublished && !everyone ? "privateDrafts" : held ? "heldDrafts" : wasPublished && !publish ? "limitDrafts" : "articles", null);
        if (text.draftLost) {
          count("unpublishedChanges", `${text.draftLost} (the published version came in)`);
        }
        // Held as a draft, it keeps what readers saw, so publishing it once checked puts that live: not its unpublished changes.
        if (held && text.drafted) {
          count("unpublishedChanges", "(the article came as a draft of its published text)");
        }
        if (publish) {
          room--;
          published.push(local.id);
        }
        const { title, content } = publish || held ? text.live : (text.draft ?? text.live);
        const changes = publish ? text.draft : null;
        const leftOut = new Map<string, LeftOut>([...content.leftOut, ...(changes?.content.leftOut ?? [])].map((item) => [item.url, item]));
        const at = dateOf(article.updatedAt) ?? dateOf(article.createdAt) ?? new Date();
        const saved = await tx.article.update({
          where: { id: local.id },
          data: {
            title,
            content: content.doc,
            body: content.text,
            publishedAt: publish ? at : null,
            updatedAt: at,
            ...(text.keywords && { keywords: keywordsOf(text.keywords) }),
            ...(forTeam && { access: "GROUPS" as const, noAccess: "HIDE" as const }),
          },
          select: { collectionId: true },
        });
        // Dated as in Featurebase, unless the article has a revision here already (the empty one a restore records): then
        // now, so the imported text is its newest version for its history, Autopilot and Verify.
        const before = await tx.articleRevision.findFirst({ where: { articleId: local.id }, select: { id: true } });
        await recordRevision(tx, local.id, local.createdById, undefined, before ? new Date() : at);
        if (changes) {
          await tx.articleChanges.create({ data: { articleId: local.id, title: changes.title, content: changes.content.doc, body: changes.content.text, collectionId: saved.collectionId } });
          await recordRevision(tx, local.id, local.createdById);
        }
        const versions = await saveVersions(tx, { id: job.projectId, plan, language }, { id: local.id, externalId: article.id, slug: local.slug, published: publish, at }, text.versions, count);
        publishedVersions.push(...versions.published);
        if (versions.refs.size > 0) {
          await remember(tx, job, "translation-ref", [...versions.refs].map(([externalId, localId]) => ({ externalId, localId })));
        }
        // Its old addresses, in each language, where an API import's article was (a crawled one's: keepOldAddress).
        if (IMPORT_SOURCES[job.source].credential === "key") {
          await keepImportedAddresses(tx, job, [...(article.url ? [{ address: article.url, to: `/help/${local.slug}` }] : []), ...versions.addresses]);
        }
        // Each image, file or video left out once, its versions' with the article's.
        versions.leftOut.forEach((item) => leftOut.has(item.url) || leftOut.set(item.url, item));
        leftOut.forEach((item) => count(DOCS_MEDIA[item.kind], MEDIA_LEFT_OUT[item.reason]));
      }
      await tx.importedRecord.updateMany({ where: { id: { in: countedRecords } }, data: { countedIn: job.id } });
      await tx.importedRecord.updateMany({ where: { id: { in: landedRecords } }, data: { contentLanded: true } });
    },
    // As publishing does (indexArticle): never twice, as only a page's saved run gets here, and only for what it filled.
    after: async () => {
      for (const articleId of published) {
        await enqueue("articleChanged", { articleId }).catch(() => {});
      }
      for (const { id, marker } of publishedVersions) {
        await versionPublished(job.projectId, id, false, marker, 0);
      }
    },
  };
}

/**
 * After the content pass: the articles it made empty that no page of it reached (not landed, not counted by this
 * import) and that are still empty here, checked against Featurebase a page at a time (by their record, reading with
 * no lock held). Nothing is deleted: one Featurebase no longer has is counted as gone and left as the empty draft it is
 * (the team can delete it); one it still has (its list shifted while the import read it) is counted as not reached and
 * left unlanded, so the next import fills it, or, retitled here, as the team's. A read that fails for another reason
 * counts it as not reached: this step only reports, so it never fails the import.
 */
async function unreachedPage(job: ImportJob, cursor: string | null): Promise<StepPage> {
  const records = await prisma.importedRecord.findMany({
    where: {
      projectId: job.projectId,
      source: job.source,
      kind: "article",
      contentLanded: false,
      OR: [{ countedIn: null }, { countedIn: { not: job.id } }],
      ...(cursor && { id: { gt: cursor } }),
    },
    orderBy: { id: "asc" },
    take: UNREACHED_PAGE,
    select: { id: true, externalId: true, localId: true, madeTitle: true },
  });
  // Still empty here (one with text or unpublished changes is the team's; one deleted here, theirs too).
  const empty = await prisma.article.findMany({
    where: { id: { in: records.map((record) => record.localId) }, deletedAt: null, content: { equals: Prisma.DbNull }, changes: { is: null } },
    select: { id: true, title: true },
  });
  const reasons = new Map<string, string>();
  for (const record of records) {
    const article = empty.find((a) => a.id === record.localId);
    if (!article) {
      continue;
    }
    // This step only reports: a read that fails for any other reason than a 404 leaves it as not reached.
    const there = await job.read.articleExists!(record.externalId).catch(() => true);
    reasons.set(
      record.id,
      !there
        ? `gone from ${IMPORT_SOURCES[job.source].name} (left as empty drafts)`
        : record.madeTitle !== null && article.title !== record.madeTitle
          ? "edited here before their text came, so left as they are"
          : "not reached (import again to bring their text)",
    );
  }
  return {
    next: records.length === UNREACHED_PAGE ? records.at(-1)!.id : null,
    // Each counted once by this import (marked so); a later import checks them again, a page at a time.
    save: async (tx) => {
      reasons.forEach((reason) => tally(job.counts, "articles", reason));
      await tx.importedRecord.updateMany({ where: { id: { in: [...reasons.keys()] } }, data: { countedIn: job.id } });
    },
  };
}
