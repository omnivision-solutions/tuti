import type { FeaturebaseAdmin, FeaturebaseArticle, FeaturebaseCollection, FeaturebaseContact, Page } from "../featurebase";
import { intercom, type IntercomAdmin, type IntercomArticle, type IntercomCollection, type IntercomContact, IntercomError, type IntercomPages } from "../intercom";
import { idLink } from "./featurebase";
import type { ImportSourceDefinition } from "./index";
import { keeper } from "./keep";

/** Unix seconds as an ISO date. */
const isoOf = (seconds: number | null | undefined) => (seconds ? new Date(seconds * 1000).toISOString() : null);
/** The last part of a help center page's address (`1234-billing`), Featurebase's slug's shape. */
const slugOf = (url: string | null | undefined) => {
  try {
    return url ? (new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? null) : null;
  } catch {
    return null;
  }
};
const idOf = (id: string | number | null | undefined) => (id === null || id === undefined || id === "" ? null : String(id));
/** A numbered list's next page (null: it was the last). */
const nextPage = (pages: IntercomPages | undefined, page: number) => ((pages?.total_pages ?? 0) > page ? String(page + 1) : null);

/** Companies' names read at once, for a page of contacts. */
const COMPANIES_AT_ONCE = 10;
/** Whole passes over the articles at most, after the first, when articles were deleted as it read them. */
const MAX_FULL_PASSES = 3;
/**
 * How far back a re-read looks before the pass it follows began (seconds, Intercom's clock): Intercom stamps its answer
 * just after it read the list, so one edited in the second before is looked at too.
 */
const STAMP_MARGIN = 1;
/** Re-reads at most after a pass (each one more only when the last needed several pages): edits never stopping can't keep it going. */
const MAX_REREADS = 10;

/**
 * Where a read of the articles list got to (its cursor, as JSON). Intercom lists them newest updated first, by page
 * number, so the list moves as it's read: one edited moves to the front (to a page already read, and would be missed),
 * one deleted moves those after it up a place (the first of the next page to the page before). So once a whole pass
 * ends, a re-read takes from the front what was updated since it began (by Intercom's clock); a re-read that needed
 * more than its first page could have missed one edited as it read, so another follows it, till one fits on a page (one
 * answer, which misses nothing). A pass that saw articles deleted (the count fell) reads the whole list again instead.
 * What comes twice is skipped by the import, as a repeated page is.
 */
type ArticlesCursor = {
  /** The page to read. */
  page: number;
  /** Only those updated since (Unix seconds); 0: the whole list. */
  since: number;
  /** The list's count at the page before, and when this pass read its first page (Intercom's clock). */
  count: number;
  began: number;
  /** This pass saw articles deleted. */
  shrank: boolean;
  /** Whole passes after the first, and re-reads since the last whole pass. */
  passes: number;
  rereads: number;
};

/** Intercom's generic picture for someone without one (…/default-avatars/…): left out, so Tuti draws its own. */
const photo = (url: string | null | undefined) => (url && !/\/default-avatars?\//.test(url) ? url : null);

const admin = (a: IntercomAdmin): FeaturebaseAdmin => ({ id: String(a.id), name: a.name, email: a.email, profilePicture: photo(a.avatar?.image_url) });

const collection = (c: IntercomCollection): FeaturebaseCollection => ({
  id: String(c.id),
  parentId: idOf(c.parent_id),
  name: c.name,
  description: c.description,
  slug: slugOf(c.url),
  order: c.order,
  createdAt: isoOf(c.created_at),
});

const article = (a: IntercomArticle): FeaturebaseArticle => ({
  id: String(a.id),
  parentId: idOf(a.parent_id) ?? idOf(a.parent_ids?.[0]),
  title: a.title,
  description: a.description,
  body: a.body,
  slug: slugOf(a.url),
  state: a.state === "published" ? "live" : "draft",
  isPublished: a.state === "published",
  // Intercom's API gives only the published version: unpublished changes aren't brought.
  isDraftDiffersFromLive: false,
  visibleBy: !a.help_center_audience || a.help_center_audience === "everyone" ? ["everyone"] : [a.help_center_audience],
  author: a.author_id ? { authorId: String(a.author_id) } : null,
  createdAt: isoOf(a.created_at),
  updatedAt: isoOf(a.updated_at),
  url: a.url,
  // Its other locales published there (`type` names the map; a key per locale).
  versions: Object.entries(a.translated_content ?? {}).flatMap(([locale, t]) =>
    t && typeof t === "object" && locale !== a.default_locale && t.state === "published" ? [{ locale, title: t.title, description: t.description, body: t.body, slug: slugOf(t.url), url: t.url }] : [],
  ),
});

export const intercomSource: ImportSourceDefinition = {
  name: "Intercom",
  credential: "key",
  status: (error) => (error instanceof IntercomError ? error.status : null),
  docsLink: idLink,
  connect: (token, { deadline, keep = keeper() }) => {
    const api = intercom(token, { deadline });
    /** Companies' names by id (null: deleted since), for a page of contacts: each read once in a run, a few at a time. */
    const companyNames = async (ids: string[]) => {
      const names = await keep("companies", async () => new Map<string, string | null>());
      const unique = [...new Set(ids)].filter((id) => !names.has(id));
      for (let i = 0; i < unique.length; i += COMPANIES_AT_ONCE) {
        const batch = unique.slice(i, i + COMPANIES_AT_ONCE);
        const read = await Promise.all(
          batch.map((id) =>
            api.get<{ name?: string | null }>(`/companies/${encodeURIComponent(id)}`).then(
              (company) => company.name ?? null,
              (error: unknown) => {
                // One deleted since is left out; any other failure fails the page, as a list's would.
                if (error instanceof IntercomError && error.status === 404) {
                  return null;
                }
                throw error;
              },
            ),
          ),
        );
        batch.forEach((id, j) => names.set(id, read[j]!));
      }
      return names;
    };
    const contact = (c: IntercomContact, names: Map<string, string | null>): FeaturebaseContact => {
      const name = names.get(c.companies?.data?.[0]?.id ?? "");
      return {
        id: c.id,
        userId: c.external_id,
        type: c.role === "lead" ? "lead" : "customer",
        email: c.email,
        name: c.name,
        profilePicture: photo(typeof c.avatar === "string" ? c.avatar : c.avatar?.image_url),
        customFields: c.custom_attributes,
        companies: name ? [{ name }] : [],
      };
    };
    /** One page of a numbered help center list (`cursor`: its number; null: the first). */
    const numbered = async <T, R>(path: string, cursor: string | null, perPage: number, map: (item: T) => R): Promise<Page<R>> => {
      const page = Number(cursor ?? 1);
      const body = await api.get<{ data: T[]; pages?: IntercomPages }>(path, { page, per_page: perPage });
      return { items: body.data.map(map), next: nextPage(body.pages, page) };
    };
    return {
      checkCredential: () => api.get("/me"),
      checks: {
        contacts: () => api.get("/contacts", { per_page: 1 }),
        // Articles' authors are its admins.
        docs: () => Promise.all([api.get("/help_center/collections", { per_page: 1 }), api.get("/articles", { per_page: 1 }), api.get("/admins")]),
        // It reads only what's here: nothing to check.
        avatars: async () => undefined,
      },
      read: {
        admins: async () => (await api.get<{ admins: IntercomAdmin[] }>("/admins")).admins.map(admin),
        contacts: async (cursor) => {
          const body = await api.get<{ data: IntercomContact[]; pages?: IntercomPages }>("/contacts", { per_page: 150, starting_after: cursor, escape_identity: "false" });
          const next = typeof body.pages?.next === "object" ? (body.pages.next?.starting_after ?? null) : null;
          // Only the first company is kept (`company`).
          const names = await companyNames(body.data.flatMap((c) => c.companies?.data?.[0]?.id ?? []));
          return { items: body.data.map((c) => contact(c, names)), next: next && next !== cursor ? next : null };
        },
        collections: (cursor) => numbered("/help_center/collections", cursor, 250, collection),
        articles: async (cursor, limit) => {
          const at: ArticlesCursor = cursor ? (JSON.parse(cursor) as ArticlesCursor) : { page: 1, since: 0, count: 0, began: 0, shrank: false, passes: 0, rereads: 0 };
          const body = await api.get<{ data: IntercomArticle[]; total_count?: number; pages?: IntercomPages }>("/articles", { page: at.page, per_page: limit ?? 100 });
          const count = body.total_count ?? 0;
          if (at.page === 1) {
            // Strictly later than the pass before, so passes can't repeat within one second of Intercom's clock.
            Object.assign(at, { count, began: Math.max(api.now(), at.began + 1), shrank: false });
          }
          // Against the page before: a creation earlier in the pass mustn't hide a deletion after it.
          at.shrank ||= count < at.count;
          at.count = count;
          const items = at.since ? body.data.filter((a) => (a.updated_at ?? 0) >= at.since) : body.data;
          // A re-read ends at the first article older than it looks for (or the list's end).
          if (items.length === body.data.length && nextPage(body.pages, at.page)) {
            return { items: items.map(article), next: JSON.stringify({ ...at, page: at.page + 1 }) };
          }
          const reread = { ...at, page: 1, since: at.began - STAMP_MARGIN };
          const next: ArticlesCursor | null =
            at.shrank && at.passes < MAX_FULL_PASSES
              ? { ...at, page: 1, since: 0, passes: at.passes + 1, rereads: 0 }
              : at.since === 0
                ? { ...reread, rereads: 0 }
                : at.page > 1 && at.rereads < MAX_REREADS
                  ? { ...reread, rereads: at.rereads + 1 }
                  : null;
          return { items: items.map(article), next: next && JSON.stringify(next) };
        },
        // A single-language help center's articles don't say theirs.
        language: async () => (await api.get<{ data: IntercomArticle[] }>("/articles", { page: 1, per_page: 1 })).data[0]?.default_locale ?? null,
        articleExists: (id) =>
          api.get(`/articles/${encodeURIComponent(id)}`).then(
            () => true,
            (error: unknown) => {
              if (error instanceof IntercomError && error.status === 404) {
                return false;
              }
              throw error;
            },
          ),
      },
    };
  },
};
