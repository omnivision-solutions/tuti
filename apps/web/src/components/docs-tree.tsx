"use client";

import { cn } from "cn";
import { BracesIcon, ChevronRightIcon, ChevronDownIcon, ChevronsUpDownIcon, ExternalLinkIcon, FileTextIcon, FolderIcon, GripVerticalIcon, LayoutGridIcon, PanelsTopLeftIcon, PanelLeftIcon, PlusIcon, SearchIcon, Trash2Icon } from "lucide-react";
import Link from "@/components/link";
import { usePathname, useSearchParams } from "next/navigation";
import { createContext, type DragEvent, type ReactNode, useContext, useEffect, useOptimistic, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { useInsetBreakpoint } from "@/hooks/use-inset-breakpoint";
import { OPEN_COMMAND_MENU } from "@/lib/command-menu-event";
import { useSidebar } from "@/components/ui/sidebar";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { ApiReferenceDialog } from "@/components/api-reference-dialog";
import { CollectionDialog, TabDialog } from "@/components/docs";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PaneResize } from "@/components/pane-resize";
import { PaneLayout } from "@/components/pane";
import { DocsBrowse } from "@/components/docs-page-header";
import { DocsTreeFold } from "@/components/docs-tree-fold";
import { SampleBadge } from "@/components/sample-badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ancestry, height, MAX_COLLECTION_DEPTH } from "@/lib/collection-tree";
import { moved, type TreeMove } from "@/lib/docs-moves";
import type { AccessChoices } from "@/server/docs-queries";
import { useDocsSaves } from "@/components/docs-saves";

export type TreeArticle = { slug: string; title: string; published: boolean; changes?: boolean; sample?: boolean };
export type TreeCollection = {
  slug: string;
  name: string;
  /** The collection it's in, or null at the top level. */
  parent: string | null;
  /** At the top level, the tab it's in (null without tabs). */
  tab: string | null;
  /** Its Lucide icon's name, if the installed Lucide has it. */
  icon: ReactNode;
  articles: TreeArticle[];
};
/** An API reference: at the top level of its tab (null without tabs), after the collections; `count` is how many of its operations are on the help center. */
export type TreeReference = { slug: string; name: string; tab: string | null; published: boolean; count: number };
export type TreeTab = { slug: string; name: string };

type Kind = "tab" | "collection" | "article";
/** A row things can be dropped on: a tab, a collection, an article (in `collection`), or the articles in no collection. */
type Over = { kind: Kind | "uncollected"; slug: string; collection?: string | null };
type Where = "before" | "after" | "into";
/** A move: into collection `into` (null: the top level, or no collection), at the top level in `tab` (undefined: where it is). */
type Move = { kind: Kind; slug: string; name: string; into: string | null; tab?: string; position?: number };
type Drop = Move & { where: Where };
/** A place in a "Move to…" menu: a collection is indented by how deep it is (`depth`: 0 at the top level) and named with the ones it's in (`name`). */
type Place = { key: string; label: string; name?: string; depth?: number; disabled?: boolean; move: () => void };

/** Where `slug` goes among `siblings` (it may be one of them) to land just before or after `target`. */
const positionAt = (siblings: { slug: string }[], slug: string, target: string, where: Where) =>
  siblings.filter((s) => s.slug !== slug).findIndex((s) => s.slug === target) + (where === "after" ? 1 : 0);
const INDENT = ["", "pl-5", "pl-8", "pl-11", "pl-14"];

/** Where a new collection goes: in collection `parent`, else at the top level of tab `tab`. */
type NewCollection = { parent: string | null; tab?: string };
const DocsWorkspaceContext = createContext<{
  projectSlug: string;
  depthOf: (slug: string) => number;
  newCollection: (at: NewCollection) => void;
  /** Opens "Add API reference", for tab `tab`. */
  newReference: (tab?: string) => void;
} | null>(null);

/**
 * "+" on a tab or a collection, and its page's "Add content": a new article (in collection `article`;
 * null: in none; false: none here) or a new collection (in `parent`, else in tab `tab`), unless
 * `parent` is as deep as collections go; at a tab's top level, an API reference too.
 */
export function AddContentMenu({
  label,
  parent,
  tab,
  article,
  className,
}: {
  /** The tree's "+" button's name ("Add to Billing"); without one, the page's "Add content" button. */
  label?: string;
  parent: string | null;
  tab?: string;
  article: string | null | false;
  className?: string;
}) {
  const workspace = useContext(DocsWorkspaceContext)!;
  const nests = parent === null || workspace.depthOf(parent) < MAX_COLLECTION_DEPTH;
  const href = `/app/${workspace.projectSlug}/help-center/new${article ? `?collection=${encodeURIComponent(article)}` : ""}`;
  return (
    <DropdownMenu>
      {label ? (
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" aria-label={label} className="text-muted-foreground" />}>
          <PlusIcon aria-hidden />
        </DropdownMenuTrigger>
      ) : (
        <DropdownMenuTrigger render={<Button className={cn("@max-[44rem]/docs-page:w-8 @max-[44rem]/docs-page:px-0", className)} />}>
          <PlusIcon aria-hidden />
          <span className="@max-[44rem]/docs-page:sr-only">Add content</span>
          <ChevronDownIcon aria-hidden className="size-3.5 @max-[44rem]/docs-page:hidden" />
        </DropdownMenuTrigger>
      )}
      <DropdownMenuContent align="end" className="w-auto min-w-40">
        {article !== false && <DropdownMenuItem render={<Link href={href} />}>New article</DropdownMenuItem>}
        {nests && <DropdownMenuItem onClick={() => workspace.newCollection({ parent, tab })}>New collection</DropdownMenuItem>}
        {parent === null && <DropdownMenuItem onClick={() => workspace.newReference(tab)}>API reference</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function NewCollectionButton({ parent }: { parent: string }) {
  const workspace = useContext(DocsWorkspaceContext)!;
  return <Button variant="ghost" size="sm" disabled={workspace.depthOf(parent) >= MAX_COLLECTION_DEPTH} className="h-8 gap-1.5 px-0 text-xs text-muted-foreground [&_svg]:size-3.5" onClick={() => workspace.newCollection({ parent })}><FolderIcon />New collection</Button>;
}

/** A row's handle: dragging its row moves it, and its menu moves it up, down, or to another place (from the keyboard too). Settings' group order uses it too. */
export function MoveMenu({
  id,
  name,
  disabled = false,
  up,
  down,
  places = [],
}: {
  id: string;
  name: string;
  disabled?: boolean;
  up?: () => void;
  down?: () => void;
  places?: Place[];
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        id={id}
        // Its menu opens on a click rather than as it's pressed, so pressing it and moving drags the row (an open menu would take the drop).
        onPointerDown={(event) => event.preventBaseUIHandler()}
        onMouseDown={(event) => event.preventBaseUIHandler()}
        render={<Button variant="ghost" size="icon-xs" aria-label={`Move ${name}`} disabled={disabled} className="cursor-grab text-muted-foreground" />}
      >
        <GripVerticalIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-40">
        <DropdownMenuItem onClick={up} disabled={!up}>
          Move up
        </DropdownMenuItem>
        <DropdownMenuItem onClick={down} disabled={!down}>
          Move down
        </DropdownMenuItem>
        {places.length > 0 && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Move to…</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-auto min-w-48">
              {places.map((place) => (
                <DropdownMenuItem
                  key={place.key}
                  onClick={place.move}
                  disabled={place.disabled}
                  aria-label={place.name}
                  className={cn("break-words", INDENT[place.depth ?? 0])}
                >
                  {place.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** One row: what it is (a link to its page) and, on hover or focus, its buttons; `data-drop` (while a row is dragged over it) marks where a drop would land. */
function Row({
  draggable,
  handlers,
  children,
  actions,
  count,
  className,
}: {
  draggable: boolean;
  handlers: object;
  children: ReactNode;
  actions?: ReactNode;
  /** How many it holds, at its end (from laptop width up, its buttons take its place on hover). */
  count?: number;
  className?: string;
}) {
  return (
    <div
      {...handlers}
      draggable={draggable}
      className={cn(
        // A quiet Docs selection across the full row, including its controls.
        "group/row relative flex min-h-8 items-center gap-0.5 rounded-lg pr-1 text-sm hover:bg-muted has-[a[aria-current=page]]:bg-accent has-[a[aria-current=page]]:text-foreground has-[a[aria-current=page]]:[&_svg]:text-foreground",
        "data-[drop=after]:shadow-[inset_0_-2px_0_0_var(--color-primary)] data-[drop=before]:shadow-[inset_0_2px_0_0_var(--color-primary)]",
        "data-[drop=into]:bg-accent data-[drop=into]:ring-2 data-[drop=into]:ring-primary",
        className,
      )}
    >
      {children}
      {count !== undefined && (
        // From laptop width up its buttons show on hover or focus, in the room they keep: its count sits there till then.
        <span
          className={cn(
            "hidden px-1.5 text-xs text-muted-foreground tabular-nums @min-[61rem]/app:absolute @min-[61rem]/app:top-1/2 @min-[61rem]/app:right-2 @min-[61rem]/app:block @min-[61rem]/app:-translate-y-1/2",
            // A row without buttons keeps it.
            actions && "@min-[61rem]/app:group-focus-within/row:hidden @min-[61rem]/app:group-hover/row:hidden @min-[61rem]/app:group-has-data-popup-open/row:hidden",
          )}
        >
          {count}
        </span>
      )}
      {actions && (
        <div className="flex shrink-0 items-center opacity-100 group-focus-within/row:opacity-100 group-hover/row:opacity-100 has-data-popup-open:opacity-100 @min-[61rem]/app:opacity-0">{actions}</div>
      )}
    </div>
  );
}

const rowLink =
  "flex min-w-0 flex-1 items-center gap-2 py-1.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:font-semibold";

/**
 * The team's docs beside a tab's, a collection's and an article's page in the app: each tab with its collections
 * (5 levels deep at most, each with its articles, then the collections in it), its API references and the articles in none
 * (on the first tab), in the order readers see them, then "Recently deleted". Tabs are managed in the switcher. A tab or a
 * collection opens its page, an article its editor; the page's own row is marked and its branch open.
 *
 * It's a nested list of links (`nav` › `ul` › `li`), each collection with a button that opens or
 * closes it (`aria-expanded`), rather than an ARIA tree: links and buttons work with Tab, Enter and
 * a screen reader as they are. Rows are dragged into place, or moved from their handle's menu (up,
 * down, "Move to…"), which works from the keyboard. A drop or a menu item is one move, shown at
 * once and applied on the server under the project's lock, in the order made. "+" on a tab or a collection adds an article or a
 * collection there. On phones it's a "Browse the help center" button above the page.
 */
export function DocsWorkspace({
  projectSlug,
  tabs: savedTabs,
  collections: savedCollections,
  references,
  uncollected: savedUncollected,
  access,
  parents,
  deleted,
  portal,
  admin,
  github,
  children,
}: {
  projectSlug: string;
  tabs: TreeTab[];
  /** Each top-level collection (by tab), then the ones in it. */
  collections: TreeCollection[];
  /** The API references, in order. */
  references: TreeReference[];
  uncollected: TreeArticle[];
  /** For a new collection's "Who can read" and where it can go (collections less than 5 levels deep, named with the ones they're in). */
  access: AccessChoices;
  parents: { slug: string; name: string }[];
  /** How many articles were deleted lately (they can be restored from the Docs home). */
  deleted: number;
  portal: string;
  /** An owner or admin: Settings' links (GitHub's, to add a repository) are for them. */
  admin: boolean;
  /** Whether this server has a GitHub App: without one, nothing is read from GitHub. */
  github: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const query = useSearchParams();
  const base = `/app/${projectSlug}/help-center`;
  const saves = useDocsSaves(projectSlug);
  const [pending, startTransition] = useTransition();
  // The moves under way, each shown at once, till the page as saved is in. One refused is taken out: its row is back where
  // it was, whatever else is still being saved.
  const [moves, showMoves] = useOptimistic<TreeMove[]>([]);
  const { tabs, collections, uncollected } = moves.reduce(moved, { tabs: savedTabs, collections: savedCollections, uncollected: savedUncollected });
  const [dragging, setDragging] = useState<{ kind: Kind; slug: string } | null>(null);
  // The row a drop would land on, marked on its element: a row passed doesn't draw the whole tree again.
  const target = useRef<Element | null>(null);
  const mark = (row: Element | null, where: Where = "into") => {
    if (target.current !== row) target.current?.removeAttribute("data-drop");
    row?.setAttribute("data-drop", where);
    target.current = row;
  };
  const [browsing, setBrowsing] = useState(false);
  const [tabsOpen, setTabsOpen] = useState(false);
  const [newTab, setNewTab] = useState(false);
  const { setOpenMobile, setOpen: setAppOpen, isMobile } = useSidebar();
  const desktop = useInsetBreakpoint(61);
  // An inset change can close the sheet through its prop without onOpenChange firing.
  if (desktop && browsing) setBrowsing(false);
  const openingApp = useRef(false);
  const openingSearch = useRef(false);
  // Where "New collection" adds one, while its dialog is open.
  const [adding, setAdding] = useState<NewCollection | null>(null);
  // The tab "API reference" adds one to, while its dialog is open.
  const [addingReference, setAddingReference] = useState<{ tab?: string } | null>(null);
  // The handle to focus again once the move is done, moved or refused, where the focus went with its row (in another
  // list it's a new element). Not from where they've gone on to meanwhile: an article they're writing in, a menu.
  const refocus = useRef<string | null>(null);

  useEffect(() => {
    const id = refocus.current;
    if (pending || !id) {
      return;
    }
    refocus.current = null;
    if (document.activeElement && document.activeElement !== document.body) {
      return;
    }
    // A phone sheet can still be mounted while its exit transition finishes.
    document.querySelectorAll<HTMLElement>(`[id="${CSS.escape(id)}"]`).forEach((handle) => {
      if (handle.getClientRects().length) handle.focus();
    });
  }, [pending, tabs, collections, uncollected]);

  // The tree by slug, for the checks the server makes too.
  const tree = collections.map((c) => ({ id: c.slug, parentId: c.parent, name: c.name }));
  // Each collection's chain up to its top-level one, once per render (rows and menus ask often, drags re-render).
  const chains = new Map(tree.map((c) => [c.id, ancestry(tree, c.id)]));
  /** How deep collection `slug` is: 1 at the top level. */
  const depthOf = (slug: string) => chains.get(slug)?.length ?? 0;
  /** Whether collection `slug` is collection `of` or one inside it. */
  const within = (slug: string, of: string) => chains.get(slug)?.some((c) => c.id === of) ?? false;

  // The page shown: /tabs/<slug>, /collections/<slug>, /references/<slug> (an API reference's: a page in the pane like
  // those, no article's editor), or an article's /<slug> (and its /history).
  const [at, slug] = pathname.startsWith(`${base}/`) ? pathname.slice(base.length + 1).split("/") : [];
  const current =
    at === "tabs" || at === "collections"
      ? { kind: at === "tabs" ? "tab" : "collection", slug: slug ?? "" }
      : // An article can be named "references": only what's under it is a reference's page.
        at === "references" && slug
        ? { kind: "reference", slug }
      : at && at !== "new" && at !== "insights"
        ? { kind: "article", slug: at }
        : null;
  // An article's editor, a new one's too.
  const editing = current?.kind === "article" || at === "new";
  const currentCollection =
    current?.kind === "collection" ? current.slug : current?.kind === "article" ? (collections.find((c) => c.articles.some((a) => a.slug === current.slug))?.slug ?? null) : at === "new" ? query.get("collection") : null;
  const branch = (chains.get(currentCollection ?? "") ?? []).map((c) => c.id);
  // Open: the current page's branch, and the ones opened since; a new page opens its branch too.
  const [open, setOpen] = useState(() => new Set(branch.length ? branch : collections[0] ? [collections[0].slug] : []));
  const [shown, setShown] = useState(pathname);
  if (shown !== pathname) {
    setShown(pathname);
    setBrowsing(false);
    if (branch.some((c) => !open.has(c))) {
      setOpen(new Set([...open, ...branch]));
    }
  }
  const toggle = (slug: string) => setOpen((was) => new Set(was.has(slug) ? [...was].filter((s) => s !== slug) : [...was, slug]));

  const childrenOf = (parent: string | null) => collections.filter((c) => c.parent === parent);

  /** The collections next to `c`: in its parent, or at the top level of its tab. */
  const siblingsOf = (c: TreeCollection) => (c.parent === null ? childrenOf(null).filter((s) => s.tab === c.tab) : childrenOf(c.parent));
  const articlesIn = (collection: string | null) => (collection === null ? uncollected : (collections.find((c) => c.slug === collection)?.articles ?? []));
  /** A collection as a "Move to…" place: indented, and named with the ones it's in ("Billing › Invoices"). */
  const placeOf = (c: TreeCollection) => ({
    key: c.slug,
    label: c.name,
    name: (chains.get(c.slug) ?? [])
      .map((p) => p.name)
      .reverse()
      .join(" › "),
    depth: depthOf(c.slug) - 1,
  });

  const move = ({ kind, slug, name, into, tab, position }: Move, focus?: string) => {
    refocus.current = focus ?? null;
    startTransition(async () => {
      const shown = { kind, slug, into, tab, position };
      showMoves((now) => [...now, shown]);
      const result =
        kind === "tab"
          ? await saves.moveTab(slug, position ?? tabs.length)
          : kind === "collection"
            ? await saves.moveCollection(slug, into, position, tab)
            : await saves.moveArticle(slug, into, position);
      if (result.error) {
        toast.error(result.error);
        startTransition(() => showMoves((now) => now.filter((each) => each !== shown)));
      } else {
        toast.success(`${name} moved`);
      }
    });
  };

  /** Where the dragged row would land on row `over`, if it can go there. */
  function dropFor(event: DragEvent, over: Over): Drop | null {
    if (!dragging || (dragging.kind === over.kind && dragging.slug === over.slug)) {
      return null;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const y = (event.clientY - rect.top) / rect.height;
    const side: Where = y < 0.5 ? "before" : "after";
    if (dragging.kind === "tab") {
      const dragged = tabs.find((s) => s.slug === dragging.slug);
      if (!dragged || over.kind !== "tab") {
        return null;
      }
      return { kind: "tab", slug: dragged.slug, name: dragged.name, into: null, position: positionAt(tabs, dragged.slug, over.slug, side), where: side };
    }
    if (dragging.kind === "collection") {
      const dragged = collections.find((c) => c.slug === dragging.slug);
      if (!dragged) {
        return null;
      }
      const base = { kind: dragging.kind, slug: dragged.slug, name: dragged.name };
      // On a tab: last at its top level.
      if (over.kind === "tab") {
        return { ...base, into: null, tab: over.slug, where: "into" };
      }
      const row = over.kind === "collection" ? collections.find((c) => c.slug === over.slug) : undefined;
      // Not on itself or one inside it: there's nowhere there for it to go.
      if (!row || within(row.slug, dragged.slug)) {
        return null;
      }
      // On a collection's middle: inside it (the server says if that's too deep).
      if (y > 0.25 && y < 0.75) {
        return { ...base, into: row.slug, where: "into" };
      }
      return {
        ...base,
        into: row.parent,
        tab: row.parent === null ? (row.tab ?? undefined) : undefined,
        position: positionAt(siblingsOf(row), dragged.slug, row.slug, side),
        where: side,
      };
    }
    const dragged = [...collections.flatMap((c) => c.articles), ...uncollected].find((a) => a.slug === dragging.slug);
    if (!dragged) {
      return null;
    }
    const base = { kind: dragging.kind, slug: dragged.slug, name: dragged.title };
    if (over.kind === "article") {
      const collection = over.collection ?? null;
      return { ...base, into: collection, position: positionAt(articlesIn(collection), dragged.slug, over.slug, side), where: side };
    }
    if (over.kind === "tab") {
      return null;
    }
    // On a collection, or on "Not in a collection": last there.
    return { ...base, into: over.kind === "uncollected" ? null : over.slug, where: "into" };
  }

  /** The drag and drop handlers for row `over`. */
  const handlers = (over: Over) => ({
    onDragStart: (event: DragEvent) => {
      event.stopPropagation();
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", over.slug);
      setDragging({ kind: over.kind as Kind, slug: over.slug });
    },
    onDragEnd: () => {
      setDragging(null);
      mark(null);
    },
    onDragOver: (event: DragEvent) => {
      const drop = dropFor(event, over);
      if (!drop) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      mark(event.currentTarget, drop.where);
    },
    onDragLeave: (event: DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
        mark(null);
      }
    },
    onDrop: (event: DragEvent) => {
      const drop = dropFor(event, over);
      event.preventDefault();
      event.stopPropagation();
      setDragging(null);
      mark(null);
      if (drop) {
        move(drop);
      }
    },
  });

  const articleRows = (articles: TreeArticle[], collection: string | null) =>
    articles.map((article) => {
      const index = articles.indexOf(article);
      const id = `move-article-${article.slug}`;
      const over: Over = { kind: "article", slug: article.slug, collection };
      const moving = { kind: "article" as const, slug: article.slug, name: article.title };
      const places = [
        ...collections.filter((c) => c.slug !== collection).map((c) => ({ ...placeOf(c), move: () => move({ ...moving, into: c.slug }, id) })),
        ...(collection === null ? [] : [{ key: "", label: "No collection", move: () => move({ ...moving, into: null }, id) }]),
      ];
      return (
        <li key={article.slug}>
          <Row
            draggable
            handlers={handlers(over)}
            className="pl-6"
            actions={
              <MoveMenu
                id={id}
                name={article.title}
                up={index > 0 ? () => move({ ...moving, into: collection, position: index - 1 }, id) : undefined}
                down={index < articles.length - 1 ? () => move({ ...moving, into: collection, position: index + 1 }, id) : undefined}
                places={places}
              />
            }
          >
            <Link
              href={`${base}/${article.slug}`}
              aria-current={current?.kind === "article" && current.slug === article.slug ? "page" : undefined}
              className={rowLink}
            >
              {collection === null && <FileTextIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
              <span title={article.title} className={cn("min-w-0 truncate", !article.published && "text-muted-foreground")}>
                {article.title}
              </span>
              {article.sample && <SampleBadge />}
              {article.changes && <span className="ml-auto size-1.5 shrink-0 rounded-full bg-status-under-review"><span className="sr-only">Unpublished changes</span></span>}
              {!article.published && <span className="shrink-0 rounded-full bg-muted px-1.5 text-xs leading-5 text-muted-foreground">Draft</span>}
            </Link>
          </Row>
        </li>
      );
    });

  const collectionRows = (siblings: TreeCollection[], label: string): ReactNode => {
    const visible = siblings;
    return (
      visible.length > 0 && (
        <ul aria-label={label}>
          {visible.map((collection) => {
            const index = siblings.indexOf(collection);
            const id = `move-collection-${collection.slug}`;
            const over: Over = { kind: "collection", slug: collection.slug };
            const inside = childrenOf(collection.slug);
            const moving = { kind: "collection" as const, slug: collection.slug, name: collection.name };
            // Every collection, but the ones it's in already or can't go in: itself, one inside it, or too deep for the ones in it.
            const levels = height(tree, collection.slug);
            const places: Place[] = [
              ...(collection.parent === null ? [] : [{ key: "", label: "Top level", move: () => move({ ...moving, into: null }, id) }]),
              ...(collection.parent === null
                ? tabs.filter((s) => s.slug !== collection.tab).map((s) => ({ key: `tab:${s.slug}`, label: `Tab: ${s.name}`, move: () => move({ ...moving, into: null, tab: s.slug }, id) }))
                : []),
              ...collections.map((c) => ({
                ...placeOf(c),
                move: () => move({ ...moving, into: c.slug }, id),
                disabled: c.slug === collection.parent || within(c.slug, collection.slug) || depthOf(c.slug) + levels > MAX_COLLECTION_DEPTH,
              })),
            ];
            const expanded = open.has(collection.slug);
            const empty = collection.articles.length === 0 && inside.length === 0;
            return (
              <li key={collection.slug}>
                <Row
                  draggable
                  handlers={handlers(over)}
                  count={collection.articles.length}
                  actions={
                    <>
                      <AddContentMenu label={`Add to ${collection.name}`} parent={collection.slug} article={collection.slug} />
                      <MoveMenu
                        id={id}
                        name={collection.name}
                        up={index > 0 ? () => move({ ...moving, into: collection.parent, position: index - 1 }, id) : undefined}
                        down={index < siblings.length - 1 ? () => move({ ...moving, into: collection.parent, position: index + 1 }, id) : undefined}
                        places={places}
                      />
                    </>
                  }
                >
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-label={collection.name}
                    disabled={empty}
                    onClick={() => toggle(collection.slug)}
                    className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:invisible"
                  >
                    <ChevronRightIcon aria-hidden className={cn("size-4 transition-transform", expanded && "rotate-90")} />
                  </button>
                  <Link
                    href={`${base}/collections/${collection.slug}`}
                    aria-current={current?.kind === "collection" && current.slug === collection.slug ? "page" : undefined}
                    className={rowLink}
                  >
                    {collection.icon ? collection.icon : <FolderIcon className="size-4 shrink-0 text-muted-foreground" />}
                    <span title={collection.name} className="min-w-0 truncate">
                      {collection.name}
                    </span>
                  </Link>
                </Row>
                {expanded && !empty && (
                  <div className="ml-3 pl-1">
                    {collection.articles.length > 0 && <ul aria-label={`Articles in ${collection.name}`}>{articleRows(collection.articles, collection.slug)}</ul>}
                    {collectionRows(inside, `Collections in ${collection.name}`)}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )
    );
  };

  /** A tab's API references, after its collections: each opens its page. They aren't moved from here. */
  const referenceRows = (list: TreeReference[]) =>
    list.length > 0 && (
      <ul aria-label="API references">
        {list.map((reference) => (
          <li key={reference.slug}>
            <Row draggable={false} handlers={{}} count={reference.count} className="@min-[61rem]/app:pr-9">
              {/* In line with the collections' names, past their chevrons. */}
              <span aria-hidden className="size-6 shrink-0" />
              <Link
                href={`${base}/references/${reference.slug}`}
                aria-current={current?.kind === "reference" && current.slug === reference.slug ? "page" : undefined}
                className={rowLink}
              >
                <BracesIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span title={reference.name} className={cn("min-w-0 truncate", !reference.published && "text-muted-foreground")}>
                  {reference.name}
                </span>
                {!reference.published && <span className="shrink-0 rounded-full bg-muted px-1.5 text-xs leading-5 text-muted-foreground">Draft</span>}
              </Link>
            </Row>
          </li>
        ))}
      </ul>
    );

  // The articles in no collection: under the first tab, where readers find them. While an article is dragged, a row to drop it there.
  const uncollectedRows = () => {
    const over: Over = { kind: "uncollected", slug: "" };
    return (
      <>
        {uncollected.length > 0 && (
          <>
            <p aria-hidden className="mt-2 px-2 py-1 group-label">Not in a collection</p>
            <ul aria-label="Articles in no collection">{articleRows(uncollected, null)}</ul>
          </>
        )}
        {dragging?.kind === "article" && (
          <Row draggable={false} handlers={handlers(over)} className="pl-6">
            <span className="py-1.5 text-muted-foreground">Not in a collection</span>
          </Row>
        )}
      </>
    );
  };

  // The tab of the page shown: the tab itself, a reference's, or the one its collection is in.
  const currentTab =
    current?.kind === "tab"
      ? current.slug
      : current?.kind === "reference"
        ? references.find((r) => r.slug === current.slug)?.tab
        : collections.find((c) => c.slug === branch.at(-1))?.tab;
  const activeTab = tabs.find((tab) => tab.slug === currentTab) ?? tabs[0];
  const sectionHeader = "flex min-w-0 flex-1 items-center py-1.5 pl-2 group-label";
  const tabSections = tabs
    .map((tab, index) => {
      const top = childrenOf(null).filter((c) => c.tab === tab.slug);
      const id = `move-tab-${tab.slug}`;
      const over: Over = { kind: "tab", slug: tab.slug };
      const moving = { kind: "tab" as const, slug: tab.slug, name: tab.name, into: null };
      return (
        <li key={tab.slug} className="flex flex-col gap-0.5">
          <Row
            draggable
            handlers={handlers(over)}
            actions={
              <>
                <AddContentMenu
                  label={`Add to ${tab.name}`}

                  parent={null}
                  tab={tab.slug}
                  // An article in no collection is on the first tab; on another, a new one starts in its first collection.
                  article={index === 0 ? null : (top[0]?.slug ?? false)}
                />
                <MoveMenu
                  id={id}
                  name={tab.name}
                  up={index > 0 ? () => move({ ...moving, position: index - 1 }, id) : undefined}
                  down={index < tabs.length - 1 ? () => move({ ...moving, position: index + 1 }, id) : undefined}
                  places={[]}
                />
              </>
            }
          >
            <Link
              href={`${base}/tabs/${tab.slug}`}
              aria-current={current?.kind === "tab" && current.slug === tab.slug ? "page" : undefined}
              className={cn(rowLink, "pl-2 text-[13.5px] font-normal aria-[current=page]:font-medium!")}
              data-tab-label
            >
              <PanelsTopLeftIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 truncate">{tab.name}</span>
            </Link>
          </Row>

        </li>
      );
    })
    .filter(Boolean);

  const footerLink = "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent/60";
  const navigation = <>
    <div className="docs-tree-heading flex h-15 shrink-0 items-center gap-1 border-b pr-2 pl-4.5">
      <h2 className="min-w-0 flex-1 truncate text-[1.0625rem] font-semibold tracking-[-0.01em]">Help center</h2>
      <Button variant="ghost" size="icon-sm" aria-label="Search the help center" className="rounded-full text-muted-foreground" onClick={() => { if (browsing) { openingSearch.current = true; setBrowsing(false); } else window.dispatchEvent(new Event(OPEN_COMMAND_MENU)); }}><SearchIcon /></Button>
      <a href={`${portal}/help`} target="_blank" rel="noreferrer" aria-label="Open on help center" className="grid size-8 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"><ExternalLinkIcon className="size-4" /></a>
      {desktop && <DocsTreeFold open={false} />}
    </div>
    <div className={cn(
      "docs-tree-content flex min-h-0 flex-1 flex-col gap-3 p-2.5 overflow-y-auto [scrollbar-width:thin] [&_nav]:flex-1",
      "[&_nav_[data-tab-label]]:text-[14px] [&_a]:text-[13.5px] [&_[aria-current='page']]:bg-accent",
      "[&_[aria-current='page']]:text-foreground [&_.group-label]:text-xs [&_.group-label]:font-medium [&_.group-label]:normal-case",
      "[&_.group-label]:tracking-[0] [&_li_li_a]:text-[13px]",
      "[&_a[aria-current='page']]:bg-transparent",
    )} onClick={(event) => { if ((event.target as Element).closest("a")) setBrowsing(false); }}>

            <Popover open={tabsOpen} onOpenChange={setTabsOpen}>
              <PopoverTrigger render={<Button variant="outline" className="docs-tab-switcher w-full justify-between rounded-lg px-3 text-[14px] font-medium shadow-none" />}>
                <span className="flex min-w-0 items-center gap-2"><PanelsTopLeftIcon className="size-4 shrink-0 text-muted-foreground" /><span className="truncate">{activeTab?.name ?? "Help center"}</span></span><ChevronsUpDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
              </PopoverTrigger>
              <PopoverContent align="start" className="w-60" onClick={(event) => { if ((event.target as Element).closest("a")) { setTabsOpen(false); setBrowsing(false); } }}>
                <ul aria-label="Tabs" className="flex flex-col gap-1">{tabSections}</ul>
                <Button variant="ghost" size="sm" className="w-full justify-start px-2 text-[13.5px] font-normal" onClick={() => { setTabsOpen(false); setNewTab(true); }}><PlusIcon />New tab</Button>
              </PopoverContent>
            </Popover>
            <div className="flex items-center gap-1">
              <Row draggable={false} handlers={{}} className="min-w-0 flex-1 pl-2">
                <Link href={base} aria-current={pathname === base ? "page" : undefined} className={rowLink}>
                  <LayoutGridIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  Overview
                </Link>
              </Row>

            </div>
            <nav aria-label="Help center" aria-busy={pending} className="flex flex-col">
              <div className="flex flex-col gap-0.5">
                <Row draggable={false} handlers={{}} className="[&>div]:opacity-100" actions={<AddContentMenu label="Add to the help center" parent={null} tab={activeTab?.slug} article={false} />}>
                  <span className={sectionHeader}>Collections</span>
                </Row>
                {collectionRows(childrenOf(null).filter((c) => !activeTab || c.tab === activeTab.slug), activeTab ? `Collections in ${activeTab.name}` : "Collections")}
                {referenceRows(references.filter((r) => !activeTab || r.tab === activeTab.slug))}
                {(!activeTab || activeTab === tabs[0]) && uncollectedRows()}
              </div>
            </nav>
            <div className="docs-tree-footer flex flex-col gap-0.5 pt-3 mt-[auto]">
              {!desktop && <Button variant="ghost" className="justify-start" onClick={() => { openingApp.current = true; setBrowsing(false); }}><PanelLeftIcon />App navigation</Button>}
              {deleted > 0 && (
                <a href={`${base}#recently-deleted`} className={footerLink}>
                  <Trash2Icon aria-hidden className="size-4 text-muted-foreground" />
                  Recently deleted <span className="ml-auto text-xs">{deleted}</span>
                </a>
              )}
            </div>

    </div>
  </>;
  return (
    <DocsWorkspaceContext value={{ projectSlug, depthOf, newCollection: setAdding, newReference: (tab) => setAddingReference({ tab }) }}>
      <PaneLayout className="docs-workspace relative">
        <aside className="docs-tree-pane relative w-(--docs-tree-width,274px) shrink-0 flex flex-col @min-[61rem]/app:[:root[data-docs-tree-folded]_&]:w-12 @max-[61rem]/app:hidden min-w-0 min-h-0 rounded-2xl bg-card ring-1 ring-border">
          <div className="docs-tree-folded hidden p-[10px_6px] @min-[61rem]/app:[:root[data-docs-tree-folded]_&]:flex @min-[61rem]/app:[:root[data-docs-tree-folded]_&]:justify-center"><DocsTreeFold open /></div>
          <div className="docs-tree-expanded flex flex-col min-h-0 h-full @min-[61rem]/app:[:root[data-docs-tree-folded]_&]:hidden">{desktop && navigation}</div>
          <PaneResize pane="docs" className="absolute inset-y-0 -right-[9px] @min-[61rem]/app:[:root[data-docs-tree-folded]_&]:hidden" />
        </aside>
        <Sheet open={browsing && !desktop} onOpenChange={setBrowsing} onOpenChangeComplete={(open) => { if (!open && openingApp.current) { openingApp.current = false; if (isMobile) setOpenMobile(true); else setAppOpen(true); } if (!open && openingSearch.current) { openingSearch.current = false; window.dispatchEvent(new Event(OPEN_COMMAND_MENU)); } }}>
          <SheetContent overlayClassName="bg-(--docs-overlay) supports-backdrop-filter:backdrop-blur-none" side="bottom" className={cn(
            "docs-tree-sheet [&::before]:[content:''] [&::before]:shrink-0 [&::before]:w-8 [&::before]:h-1 [&::before]:rounded-[4px]",
            "[&::before]:bg-input [&::before]:m-[8px_auto_0] [inset:64px_8px_8px]! h-auto! max-h-[calc(100dvh_-_72px)]",
            "gap-0 rounded-2xl border border-border bg-card",
            "[&_.docs-tree-content]:min-h-0 max-sm:top-20! [&_.docs-tree-heading]:pr-14.5",
            "[&_>_[data-slot='sheet-close']]:top-5.5 [&_>_[data-slot='sheet-close']]:right-3.5",
          )}>
            <SheetTitle className="sr-only">Help center navigation</SheetTitle>
            {!desktop && navigation}
          </SheetContent>
        </Sheet>
        <DocsBrowse value={{ open: browsing, browse: () => setBrowsing(true) }}>
          {/* A page's pane, its header held at the top as it scrolls (DocsPageHeader); an article's editor brings its own
              panes (the editor's, its tools'), so there it's only their row. */}
          <div data-editing={editing} className={cn(
            "docs-page-content @container/docs-page flex min-h-0 min-w-0 flex-1 flex-col gap-6 [--docs-pad:2rem] @max-[61rem]/app:[--docs-pad:1.5rem] @max-[40rem]/app:[--docs-pad:1rem]",
            // Its header stays at the top: what's focused or scrolled to clears it (DocsPageHeader measures itself, pills and all;
            // before that, a header's height with its pills' row or without).
            "overflow-y-auto scroll-pt-[calc(var(--docs-header-height,3.875rem)+0.5rem)] has-[[data-slot=docs-page-header]_nav]:scroll-pt-[calc(var(--docs-header-height,7rem)+0.5rem)] rounded-2xl bg-card px-(--docs-pad) pb-7 ring-1 ring-border [scrollbar-width:thin] [&_>_*]:shrink-0",
            "data-[editing=true]:overflow-visible data-[editing=true]:rounded-none data-[editing=true]:bg-transparent data-[editing=true]:p-0 data-[editing=true]:ring-0",
          )}>{children}</div>
        </DocsBrowse>
      </PaneLayout>
      <TabDialog projectSlug={projectSlug} first={tabs.length === 0 && collections.length > 0} open={newTab} onOpenChange={setNewTab} renderTrigger={false} />
      {adding && (
        <CollectionDialog
          projectSlug={projectSlug}
          parents={parents}
          tabs={tabs}
          access={access}
          open
          onOpenChange={(next) => {
            if (!next) {
              // Its parent opens, to show it.
              if (adding.parent) {
                setOpen((was) => new Set([...was, adding.parent!]));
              }
              setAdding(null);
            }
          }}
          defaultParent={adding.parent}
          defaultTab={adding.tab}
        />
      )}
      {addingReference && <ApiReferenceDialog projectSlug={projectSlug} tabs={tabs} defaultTab={addingReference.tab} admin={admin} github={github} onClose={() => setAddingReference(null)} />}
    </DocsWorkspaceContext>
  );
}
