import type { ChangelogTag } from "@tuti/db";
import type { Language } from "@tuti/shared/languages";
import { MESSAGES } from "@tuti/shared/messages";
import { createTranslator } from "next-intl";
import { RichText } from "@tuti/content/react";
import { excerpt as excerptOf, type Doc, type MediaUrls } from "@tuti/content";
import { ArrowRightIcon, LightbulbIcon } from "lucide-react";
import Link from "@/components/link";
import type { ReactNode } from "react";

import { ChangelogExcerpt } from "@/components/changelog-excerpt";
import { ChangelogReactions } from "@/components/changelog-reactions";
import { TagBadge } from "@/components/changelog-tag";
import { PortalPageHeader } from "@/components/portal-page-header";
import { SampleBadge } from "@/components/sample-badge";
import { formatDate, shortDate } from "@/lib/format";
import { withBase } from "@/lib/portal-base";
import { postPath } from "@/lib/post-urls";
import type { Reaction, ReactionCounts } from "@/lib/reactions";
import { cn } from "@/lib/utils";


/** The list's excerpts, every entry's the same: at most these characters and lines (its clamp is three lines too). */
const EXCERPT = { chars: 300, lines: 3 };

export type PublishedEntry = {
  id: string;
  /** The team's and the API's; never a reader's (ReaderEntry). */
  number: number;
  /** What readers know it by: its address's last part (changelogKey). */
  slug: string;
  title: string;
  tags: ChangelogTag[];
  publishedAt: Date;
  doc: Doc;
  /** Its cover image, as a document of that one image (the entry's title its text), signed with `doc`; null for none. */
  cover: Doc | null;
  posts: { number: number; title: string; voteCount: number; board: { slug: string } }[];
  reactions: ReactionCounts;
  /** The ones the signed-in reader left. */
  reacted: Reaction[];
  /** Sample content (server/sample-content.ts): labelled Sample. */
  sample: boolean;
  /** Its title's and text's language where they're its version's in the page's language (docs/plan.md L17). */
  lang?: string;
  /** Asked in another language and not translated into it: shown in the default language's. */
  untranslated?: true;
};

/** A published entry as readers get it: by its slug, never its number (which would say the order entries were written in). */
export type ReaderEntry = Omit<PublishedEntry, "id" | "number">;

/** An entry's title's id (its article is named by it). With an underscore, which no heading's id has (docHeadings): a section of its text never shares it. */
export const entryTitleId = (slug: string) => `entry_${slug}`;

/** A published changelog entry on the portal: date, tags, title (linking to its page), text and what it completes. */
export function ChangelogEntryView({
  entry,
  mediaUrls,
  heading = "h2",
  linkTarget,
  react,
  base = "",
  lang,
  language = "en",
  dateMargin = false,
  back,
  excerpt = false,
  eager = false,
}: {
  entry: ReaderEntry;
  mediaUrls: MediaUrls | null;
  heading?: "h1" | "h2";
  /** "_blank" in the widget: links open on the portal, not in the panel. */
  linkTarget?: "_blank";
  /** Shows the reaction buttons (on the portal's pages, not in the widget). */
  react?: { projectSlug: string; signedIn: boolean };
  /** What its links go under: the path the portal is under on the team's site (see lib/portal-base.ts), then the language's prefix (portalLinkBase). */
  base?: string;
  /** Its title's and text's language where the page is in another (teamLanguage). */
  lang?: string;
  /** The portal page's language, for its own words and dates (the widget's are English, for now). */
  language?: Language;
  /** On wide screens the date sits in a margin left of the entry (the changelog's list); on phones it stays above the title. */
  dateMargin?: boolean;
  /** Its own page on the portal: the shared page header (this way back, the 36px title, its tags and date under it). */
  back?: ReactNode;
  /** The changelog's list: its text as an excerpt linking to its page, under its cover. */
  excerpt?: boolean;
  /** Its cover loads at once (the list's first, likely in view), not once scrolled near. */
  eager?: boolean;
}) {
  const Title = heading;
  // Its title and text: its version's language where translated, else the team's; the ideas' titles stay the team's (lang).
  const textLang = entry.lang ?? lang;
  const t = createTranslator({ locale: language, messages: MESSAGES[language] });
  // The portal's own pages (its list, or an entry's page, which has the reactions): a reading size and bigger (still grey)
  // tags; the widget's panel (an h1 too) keeps the base.
  const onPage = dateMargin || !!react;
  const at = (path: string) => withBase(base, path);
  // In the list the title's link stretches over the entry (its text, its cover), so they open its page too, while one link
  // per entry is all keyboards and screen readers meet; what's clickable or hoverable on its own (the tags, the ideas, the
  // reactions) sits above it. Its own z keeps it over the faded excerpt, whose mask paints it in a layer of its own.
  const above = excerpt ? "relative z-10 max-w-full self-start" : undefined;
  // In the list, short ("7 Nov 2026"), as in its margin.
  const date = <time dateTime={entry.publishedAt.toISOString()}>{dateMargin ? shortDate(entry.publishedAt, language) : formatDate(entry.publishedAt, language)}</time>;
  // Its tags (grey; Breaking red) and, on phones or its own page, its date: above the title, or under it on its page.
  const meta = (
    <span className={cn("flex flex-wrap items-center gap-2 text-sm text-muted-foreground", above)}>
      {entry.tags.map((tag) => (
        <TagBadge key={tag} tag={tag} className={cn(onPage && "h-6 rounded-md px-2 text-[0.8125rem] font-semibold")} />
      ))}
      <span className={cn("font-medium", dateMargin && "lg:hidden")}>{date}</span>
      {entry.sample && <SampleBadge />}
    </span>
  );
  return (
    <article className="flex gap-6" aria-labelledby={entryTitleId(entry.slug)}>
      {/* On the list's timeline (wide screens): the date in a margin, a dot by it on the line down the list. A long one (Portuguese's "26 de nov. de 2026") wraps in it. */}
      {dateMargin && (
        <p className="relative hidden w-[6.875rem] shrink-0 pt-[2.375rem] pl-4 text-sm font-medium text-muted-foreground tabular-nums lg:block">
          <time dateTime={entry.publishedAt.toISOString()}>{shortDate(entry.publishedAt, language)}</time>
          <span aria-hidden className="absolute top-[2.875rem] left-0 size-[0.5625rem] -translate-x-1/2 -translate-y-1/2 rounded-full bg-background shadow-[0_0_0_1.5px_var(--color-muted-foreground),0_0_0_5px_var(--color-background)]" />
        </p>
      )}
      <div className={cn("flex min-w-0 flex-1 flex-col gap-3", excerpt && "relative")}>
        {back ? (
          <PortalPageHeader back={back} title={<span lang={textLang}>{entry.title}</span>} titleId={entryTitleId(entry.slug)} description={meta} className="mb-4" />
        ) : (
          <>
            {meta}
            <Title
              lang={textLang}
              id={entryTitleId(entry.slug)}
              className={cn(
                "font-heading font-semibold tracking-tight break-words",
                onPage ? "-mt-1 text-2xl leading-tight font-[650] tracking-[-0.022em] sm:text-[1.75rem]" : "text-xl",
              )}
            >
              {heading === "h2" ? (
                <Link
                  href={at(`/changelog/${entry.slug}`)}
                  target={linkTarget}
                  className={cn("hover:underline", excerpt && "after:absolute after:inset-0 after:z-[1]")}
                >
                  {entry.title}
                </Link>
              ) : (
                entry.title
              )}
            </Title>
          </>
        )}
        {entry.cover && (
          <RichText
            doc={entry.cover}
            mediaUrls={mediaUrls}
            eager={eager}
            // The widget's panel caps it, so the entry's title and text show under it rather than a screen below.
            className={cn("rich-text", onPage ? "[&_img]:rounded-xl [&_img]:border-0 [&_img]:shadow-card [&_img]:ring-1 [&_img]:ring-card-edge" : "[&_img]:max-h-48 [&_img]:w-full [&_img]:object-cover")}
          />
        )}
        {excerpt ? (
          <div lang={textLang}>
            <Excerpt doc={entry.doc} />
          </div>
        ) : (
          // Its own page: the reading style, as a help article's (docs/design.md, Rich text); the widget's panel keeps the base.
          // On the portal's page (`back`) its headings have ids, for "On this page" beside it.
          <RichText lang={textLang} doc={entry.doc} mediaUrls={mediaUrls} headingIds={!!back} className={cn("rich-text break-words", onPage && "article-text gap-4 text-reading")} />
        )}
        {onPage && entry.posts.length > 0 ? (
          // The ideas it shipped, with how many asked: a pill each. One idea: the entry's title says which (its title is read
          // out after the pill's words); more than one: each pill shows its idea's title.
          <ul className={cn("flex flex-wrap gap-2", above)}>
            {entry.posts.map((post) => (
              <li key={post.number} className="min-w-0 max-w-full">
                <Link
                  href={at(postPath(post))}
                  target={linkTarget}
                  className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-full bg-secondary px-3 text-[0.8125rem] font-semibold text-secondary-foreground transition-colors hover:bg-secondary-hover [&>svg]:text-muted-foreground"
                >
                  <LightbulbIcon aria-hidden className="size-3.5 shrink-0" />
                  {/* The ideas' titles are people's words (lang); the rest the portal's. */}
                  <span className="min-w-0 truncate">
                    {entry.posts.length > 1 ? <span lang={lang}>{post.title}</span> : t("changelog.builtFromIdea")} · {t("feedback.votes", { count: post.voteCount })}
                    {entry.posts.length === 1 && (
                      <span className="sr-only">
                        : <span lang={lang}>{post.title}</span>
                      </span>
                    )}
                  </span>
                  <ArrowRightIcon aria-hidden className="size-3.5 shrink-0" />
                </Link>
              </li>
            ))}
          </ul>
        ) : entry.posts.length > 0 && (
          <p className={cn("text-sm text-muted-foreground", above)}>
            {t.rich("changelog.completes", {
              // The ideas, listed as the language lists ("A, B, C"), each a link in its own language.
              posts: () => {
                let n = 0;
                return new Intl.ListFormat(language, { type: "unit", style: "short" }).formatToParts(entry.posts.map((post) => post.title)).map((part, i) => {
                  if (part.type === "literal") {
                    return part.value;
                  }
                  const post = entry.posts[n++]!;
                  return (
                    <Link key={i} href={at(postPath(post))} target={linkTarget} lang={lang} className="text-foreground hover:underline">
                      {post.title}
                    </Link>
                  );
                });
              },
            })}
          </p>
        )}
        {react && (
          <div className={above}>
            <ChangelogReactions
              projectSlug={react.projectSlug}
              slug={entry.slug}
              counts={entry.reactions}
              reacted={entry.reacted}
              signedIn={react.signedIn}
              quiet={dateMargin}
            />
          </div>
        )}
      </div>
    </article>
  );
}

/** An entry's text in the list: plain (no images, embeds or code), cut at its clamp's characters and lines. */
function Excerpt({ doc }: { doc: Doc }) {
  const { text, cut } = excerptOf(doc, EXCERPT.chars, EXCERPT.lines);
  return text ? <ChangelogExcerpt text={text} cut={cut} /> : null;
}
