import type { ImportSource } from "@tuti/db";

import type {
  ArticleVersion,
  FeaturebaseAdmin,
  FeaturebaseArticle,
  FeaturebaseBoard,
  FeaturebaseChangelog,
  FeaturebaseCollection,
  FeaturebaseComment,
  FeaturebaseContact,
  FeaturebaseConversation,
  FeaturebasePost,
  FeaturebaseVoter,
  Page,
} from "../featurebase";
import { cannySource } from "./canny";
import { featurebaseSource } from "./featurebase";
import { intercomSource } from "./intercom";
import { ferndeskSource } from "./ferndesk";
import { websiteSource } from "./website";
import { frillSource } from "./frill";
import { noltSource } from "./nolt";
import { csvSource } from "./csv";
import type { Keep } from "./keep";
import { userjotSource } from "./userjot";

/**
 * How the import's part jobs read a source (packages/jobs/src/import-*.ts): each a page at a time (`cursor` null: the
 * first) or one record, null for one the source no longer has. Records are in Featurebase's shapes, the first source's:
 * another source maps its own into them, and the part jobs bring them into Tuti as they do Featurebase's. A source has
 * the readers its parts use (the part jobs assert them): feedback, docs and inbox also read `admins` (who wrote it), and
 * feedback and inbox `contact` (people the contacts' list missed).
 */
export type ImportReaders = Partial<{
  admins: () => Promise<FeaturebaseAdmin[]>;
  contacts: (cursor: string | null) => Promise<Page<FeaturebaseContact>>;
  contact: (id: string) => Promise<FeaturebaseContact | null>;
  /** Companies as records, each with a page of its members (a company with more comes again, `first` false), after the contacts. */
  companies: (cursor: string | null) => Promise<Page<ImportCompany>>;
  boards: () => Promise<FeaturebaseBoard[]>;
  /**
   * A source whose posts and comments don't say whether they're held for approval (UserJot's): a page of the list of
   * those published (approved), by id, read from `since` (none: its oldest post's date) to now, or on from `cursor` (the
   * same read's next page). `window`: the period read (`since` later than asked: the list doesn't reach back that far,
   * so what's older is taken as published). Read by Feedback's first step, then on from where it ended before each
   * page of posts or comments is judged (import-feedback.ts).
   */
  approvals: (cursor: string | null, since?: string) => Promise<{ ids: string[]; next: string | null; window: { since: string; until: string } }>;
  /** Oldest first. */
  posts: (cursor: string | null) => Promise<Page<FeaturebasePost>>;
  /** Null: the post is gone. */
  voters: (postId: string, cursor: string | null) => Promise<Page<FeaturebaseVoter> | null>;
  /** Oldest first, private ones too. */
  comments: (cursor: string | null) => Promise<Page<FeaturebaseComment>>;
  /** Oldest first, drafts too. */
  changelog: (cursor: string | null, limit: number) => Promise<Page<FeaturebaseChangelog>>;
  collections: (cursor: string | null) => Promise<Page<FeaturebaseCollection>>;
  /** Drafts too. */
  articles: (cursor: string | null, limit?: number) => Promise<Page<FeaturebaseArticle>>;
  /**
   * A source whose list is only its articles' addresses (a crawled site): an article's text, read when the content pass
   * gets to it, within its time, so one already brought across is never read again. Null: gone or refused (left for
   * the last check, articleExists); throws: failing for a while (the pass stops there, and reads it again next).
   */
  article: (item: FeaturebaseArticle) => Promise<FeaturebaseArticle | null>;
  /** Its unpublished changes. */
  articleDraft: (id: string) => Promise<FeaturebaseArticle | null>;
  articleExists: (id: string) => Promise<boolean>;
  /** A source whose list doesn't carry an article's other languages (`versions`): its versions published there, read with its text. */
  articleVersions: (item: FeaturebaseArticle) => Promise<ArticleVersion[]>;
  /** A source whose links count only on its help center's own hosts (docsLink's `hosts`): those hosts. */
  docsHosts: () => Promise<ReadonlySet<string>>;
  /** The help center's default language, as the source names it (`de`, `pt-BR`); null when it doesn't say. */
  language: () => Promise<string | null>;
  conversations: (cursor: string | null, limit: number) => Promise<Page<FeaturebaseConversation>>;
  conversation: (id: string) => Promise<FeaturebaseConversation | null>;
  /**
   * A source that finds its records by crawling (a help center by address): a step's worth of finding, from where the
   * import's kept state (connect's `state`) left it. The help center's first step runs it until `done`, keeping `state` on
   * the import (`data_import.sourceState`) with each page, so every later step, in whichever worker, reads the same list.
   * `waitMs`: the site failed for a while after this step fetched something: the import keeps where it got to and waits.
   */
  find: () => Promise<{ state: unknown; done: boolean; progress: string; waitMs?: number }>;
}>;

/**
 * A company with some of its members (their contact ids). `first`: its first page of members, so it's counted once;
 * `properties`: what the source says of it, those Tuti's properties take.
 */
export type ImportCompany = {
  id: string;
  externalId: string | null;
  name: string;
  domain: string | null;
  properties: Record<string, unknown>;
  first: boolean;
  memberIds: string[];
};

/** The parts an import can bring (IMPORT_PARTS' names). */
export type ImportPart = "team" | "contacts" | "feedback" | "changelog" | "docs" | "inbox" | "avatars";

/** A source connected with its credential: its key checked, each part's list checked, and read. */
export type ImportConnection = {
  /** Fails when the source refuses the credential. */
  checkCredential: () => Promise<unknown>;
  /** The parts it can bring (@tuti/jobs IMPORT_PARTS' names), each with how a credential is checked for it (its list read once). */
  checks: Partial<Record<ImportPart, () => Promise<unknown>>>;
  read: ImportReaders;
};

/** A tool an import brings from (docs/plan.md, Switching from Featurebase). */
export type ImportSourceDefinition = {
  /** As the team's messages say it. */
  name: string;
  /** What the team gives it: an API key, the address of a public site, or files it uploaded (named in connect's `state`). */
  credential: "key" | "url" | "file";
  /**
   * Reading stops past `deadline` (ms since the epoch). `state`: what its `find` kept on the import (none yet, or a
   * check). `projectId`: the project it imports into (none for the start's check). `bigPages`: a file's (ImportJob).
   * `keep`: for what it reads whole, so the run's next pages don't read it again (none: this connection's alone).
   * `again`: the page was begun before and never saved (it failed, or its run ended first): a source that reads in a way
   * that may not work reads it the sure way.
   */
  connect: (credential: string, options: { deadline: number; state?: unknown; projectId?: string; bigPages?: boolean; keep?: Keep; again?: boolean }) => ImportConnection;
  /** A source's error's HTTP status (0: unreachable), null for any other error. */
  status: (error: unknown) => number | null;
  /**
   * What a link in its help center's content points at, by its address's path (and the whole address, `url`, for a
   * source whose ids are addresses): an article or collection (`kind`, or
   * either) by its id or its `ref` (FeaturebaseArticle's), null for neither; `language`: a translation's, as the address
   * names it, its `ref` that version's. `hosts`: its reader docsHosts', where it has one. Without it, links stay as they are.
   */
  docsLink?: (path: string, url: URL, hosts: ReadonlySet<string>) => { kind?: "article" | "collection"; ref: string; language?: string } | null;
};

/** Every source, by the import row's `source`: adding one is its enum value, its file and its line here. */
export const IMPORT_SOURCES: Record<ImportSource, ImportSourceDefinition> = {
  FEATUREBASE: featurebaseSource,
  INTERCOM: intercomSource,
  FERNDESK: ferndeskSource,
  CANNY: cannySource,
  WEBSITE: websiteSource,
  FRILL: frillSource,
  NOLT: noltSource,
  CSV: csvSource,
  USERJOT: userjotSource,
};
