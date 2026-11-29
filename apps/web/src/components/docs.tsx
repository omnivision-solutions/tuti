"use client";

import type { Doc, MediaUrls } from "@tuti/content";
import { editedSections } from "@tuti/content";
import { RichText } from "@tuti/content/react";
import { cn } from "cn";
import { CheckIcon, ChevronDownIcon, DiffIcon, EyeOffIcon, PlusIcon, Trash2Icon, Undo2Icon } from "lucide-react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { useEditorSlot } from "@/components/use-editor-slot";
import { useDocsMoreFocus } from "@/components/docs-page-header";
import { ArticleToolButtons } from "@/components/article-tools";
import { useRouter } from "next/navigation";
import { createContext, type ReactNode, startTransition as inTransition, useActionState, useContext, useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { CollectionSelect } from "@/components/collection-select";
import { IconField } from "@/components/icon-field";
import type { ImageEditing } from "@/components/image-generator";
import { BARE_TITLE, RichEditor } from "@/components/rich-editor";
import { ScreenshotLines } from "@/components/screenshot-lines";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SettingBlock, SettingRow, SettingsCard } from "@/components/settings-card";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { type GroupOption, WhoCanRead } from "@/components/who-can-read";
import { afterOwnSave, staysAsItWas } from "@/lib/article-saves";
import { keepingFields } from "@/lib/forms";
import { previewUrl } from "@/lib/portal-base";
import type { Access, WithoutAccess } from "@/lib/read-access";
import type { AccessChoices } from "@/server/docs-queries";
import type { ArticleSaveState, NewestVersion as NewestVersionData } from "@/server/docs";
import type { FormState } from "@/server/form-state";
import type { DocsLanding } from "@/server/operations/docs";
import { saveArticle } from "@/server/docs";
import { type ArticleActionResult, useArticleSaves } from "@/components/article-saves";
import type { LineScreenshots } from "@/server/operations/screenshots";
import { useRefreshingSave } from "@/components/refreshing-save";
import { useDocsSaves } from "@/components/docs-saves";
import { useInOrder } from "@/components/trpc";

type Article = {
  slug: string;
  title: string;
  content: Doc;
  published: boolean;
  /** The newest version as the editor opened (its id from articles.revisions): saves say they were made on it. */
  revision: string | null;
};
type CollectionOption = { slug: string; name: string };
/** An article's collection and "Show the updated date": in its Settings panel. */
export type ArticlePlace = { collection: string | null; showUpdatedDate: boolean };

const ARTICLE_FORM = "article-form";
const ArticleEditorContext = createContext<{
  pending: boolean;
  setPending: (pending: boolean) => void;
  /** A new article's: picked in the panel, sent by its form's "Save draft" (a saved article's panel saves its own). */
  place: ArticlePlace;
  setPlace: (place: ArticlePlace) => void;
  collections: CollectionOption[];
  /** Whether the form has changes not saved: Publish waits for a save (the text shown may not be what it publishes). */
  unsaved: boolean;
  setUnsaved: (unsaved: boolean) => void;
} | null>(null);

/**
 * An article's editor: what ArticleSaveButton (in the top bar) and ArticleSettings (its panel) share
 * with its ArticleForm (below it): whether it's saving, the collections, and a new article's place.
 */
export function ArticleEditor({
  collections,
  defaultCollection = null,
  children,
}: {
  collections: CollectionOption[];
  /** A new article's collection to start with (a collection's "New article"). */
  defaultCollection?: string | null;
  children: ReactNode;
}) {
  const [pending, setPending] = useState(false);
  const [place, setPlace] = useState<ArticlePlace>({ collection: defaultCollection, showUpdatedDate: true });
  const [unsaved, setUnsaved] = useState(false);
  return <ArticleEditorContext value={{ pending, setPending, place, setPlace, collections, unsaved, setUnsaved }}>{children}</ArticleEditorContext>;
}

/**
 * An article's place as a form sends it (`showUpdatedDate` "on" or "off"). With `loaded` (what the
 * form opened with), only what was changed since: what someone else saved meanwhile stays.
 */
export function PlaceFields({ place, loaded }: { place: ArticlePlace; loaded?: ArticlePlace }) {
  return (
    <>
      {place.collection !== loaded?.collection && <input type="hidden" name="collection" value={place.collection ?? ""} />}
      {place.showUpdatedDate !== loaded?.showUpdatedDate && (
        <input type="hidden" name="showUpdatedDate" value={place.showUpdatedDate ? "on" : "off"} />
      )}
    </>
  );
}

/** A new article's collection, picked where it's shown (Settings has the same, and the rest of its place). */
function ArticlePlaceLine() {
  const { place, setPlace, collections } = useArticleEditor();
  const items = [{ value: null, label: "No collection" }, ...collections.map((c) => ({ value: c.slug, label: c.name }))];
  return (
    <span className="inline-flex items-center gap-2">
      <span id="new-article-place">
        In<span className="sr-only"> collection</span>
      </span>
      <CollectionSelect
        items={items}
        value={place.collection}
        onChange={(collection) => setPlace({ ...place, collection })}
        labelledBy="new-article-place"
        className="h-7 w-auto gap-1.5 px-2 text-xs"
      />
    </span>
  );
}

/** The ArticleEditor around it. */
export function useArticleEditor() {
  const editor = useContext(ArticleEditorContext);
  if (!editor) {
    throw new Error("useArticleEditor needs an ArticleEditor around it");
  }
  return editor;
}

/**
 * The article's Save in the top bar (on phones the bar at the bottom): it submits the ArticleForm below. `label`: a new
 * article's "Save draft" (`filled`: its main action). `outline` beside a Publish, the screen's one filled button.
 */
export function ArticleSaveButton({ label = "Save", outline = false, filled = false }: { label?: string; outline?: boolean; filled?: boolean }) {
  // Filled once there's something to save (an outline beside a Publish): an article as saved has no call to act.
  const { pending, unsaved } = useArticleEditor();
  return (
    // Quiet (an outline) while there's nothing to save; still a button (on an article it can't edit it points to why).
    <Button
      type="submit"
      form={ARTICLE_FORM}
      className="docs-article-save"
      disabled={pending}
      variant={outline || (!filled && !unsaved) ? "outline" : "default"}
    >
      {pending ? (
        "Saving…"
      ) : label === "Save" && !unsaved ? (
        <>
          <CheckIcon className="size-3.5" />
          Saved
        </>
      ) : (
        label
      )}
    </Button>
  );
}

/** Writes a new article (`article` null) or edits one: title and text (its collection and settings are in ArticleSettings). */
export function ArticleForm({
  projectSlug,
  article,
  mediaUrls,
  defaultTitle,
  sections = false,
  findings,
  screenshots = null,
  canTakeScreenshots = false,
  imageEditing,
  askAi,
}: {
  findings?: import("@/components/verification-marks").VerificationFinding[];
  /** Its "[Screenshot: …]" lines and their runs (a saved article's). */
  screenshots?: LineScreenshots | null;
  /** An owner or admin: they take screenshots (articles.takeScreenshots). */
  canTakeScreenshots?: boolean;
  projectSlug: string;
  article: Article | null;
  mediaUrls: MediaUrls | null;
  /**
   * Whether it has sections (two headings or more), as it opened: the portal gives such an article 46rem beside "On this
   * page", any other 43rem, and so does its editor, so the text wraps as it will publish.
   */
  sections?: boolean;
  /** A new article's title to start with (a question from the insights' gaps). */
  defaultTitle?: string;
  /** "Edit with AI" on the text's images; null where the server can't make images. */
  imageEditing?: ImageEditing | null;
  /** Ask AI on selected text, where the server has AI; `paused`: the project is out of credits. */
  askAi?: { paused: boolean } | null;
}) {
  // The page's save queue: an article's actions wait behind the tree's tRPC moves and the rest, as one queue (useInOrder).
  const inOrder = useInOrder();
  const saves = useArticleSaves(projectSlug);
  const [wide] = useState(sections);
  // The text shown (`opened`) and the version its saves are made on (`base`), kept while it has edits not saved,
  // whatever is saved meanwhile (Autopilot's edit landing, a teammate's save): what was typed is never replaced, and its
  // save says the version it was made on. With nothing unsaved, a newer saved version starts the form afresh (`shown`).
  // After its own save the next is made on that one, even if more was typed while it saved (that stays too).
  const [opened, setOpened] = useState(article);
  const [base, setBase] = useState(article?.revision ?? null);
  const [shown, setShown] = useState(0);
  const [dirty, setDirty] = useState(false);
  // The text as it last had the article (as opened, or as it last sent): its save says which sections its user changed
  // since, so only those go in (the rest staying as they are now, whoever changed them).
  const [had, setHad] = useState<Doc | null>(article?.content ?? null);
  // The title as typed, and whether its user changed it since it opened or last saved.
  const [title, setTitle] = useState(article?.title ?? defaultTitle ?? "");
  // The title field grows with its lines (`field-sizing`); where a browser lacks that (Firefox), by its scroll height.
  const titleField = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (CSS.supports("field-sizing", "content")) {
      return;
    }
    // The field as it is now: a newer version remounts it (`shown`).
    const fit = () => {
      const field = titleField.current;
      if (field) {
        field.style.height = "auto";
        field.style.height = `${field.scrollHeight}px`;
      }
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [title, shown]);
  const [titleChanged, setTitleChanged] = useState(false);
  // Title changes counted: one made while a save runs keeps it changed after it.
  const titleChanges = useRef(0);
  // After its own save merged Autopilot's edits in while more was typed: the version saved, which the next save saw.
  const [seenSaved, setSeenSaved] = useState<NewestVersionData | null>(null);
  // The version that save left: its own, for the next save to say (edits landing after it are layered on, not "someone's").
  const [own, setOwn] = useState<string | null>(null);
  // Changes made, counted: one made while a save runs keeps the form unsaved after it.
  const changes = useRef(0);
  const changed = () => {
    changes.current++;
    setDirty(true);
  };
  const newer = article !== null && article.revision !== base;
  // (Set as it renders, as React has it for state that follows a prop.)
  if (newer && !dirty) {
    setOpened(article);
    setBase(article.revision);
    setShown(shown + 1);
    setTitle(article.title);
    setTitleChanged(false);
    setHad(article.content);
    setSeenSaved(null);
    setOwn(null);
  }
  const [state, action, pending] = useActionState<ArticleSaveState, FormData>(async (prev, formData) => {
    const before = changes.current;
    const titleBefore = titleChanges.current;
    const sent = formData.get("content");
    const text: Doc = sent ? (JSON.parse(String(sent)) as Doc) : { type: "doc", content: [] };
    if (had) {
      formData.set("edited", JSON.stringify(editedSections(had, text)));
    }
    const result = await inOrder(() => saveArticle(projectSlug, article?.slug ?? null, prev, formData));
    // A save that changed nothing leaves the editor as it was, unless it has the newest exactly now (staysAsItWas).
    const unchanged = staysAsItWas(result.saved, title);
    if (!result.error) {
      // What it sent is what it has now, for its next save to say what changed since.
      if (!unchanged) {
        setHad(text);
      }
      // The title it sent is saved: not changed any more, unless typed in again while it saved.
      if (titleChanges.current === titleBefore) {
        setTitleChanged(false);
      }
      const typed = changes.current !== before;
      if (!typed) {
        setDirty(false);
      }
      // Typed while it saved: kept, its next save made on what it matches (afterOwnSave). So too when it has the newest
      // exactly (no new version, its text and title the newest's), which the page then shows unchanged.
      if (result.saved && !unchanged && (typed || !result.saved.newVersion)) {
        const next = afterOwnSave(base, result.saved);
        setBase(next.base);
        // Seen only as it's shown beside the text (NewestVersion below).
        setSeenSaved(next.show && result.saved.version ? result.saved.version : null);
        setOwn(next.own);
      }
      toast.success("Saved");
    }
    return result;
  }, {});
  // The top bar's Save (ArticleSaveButton) says when it's saving too.
  const { setPending, place, setUnsaved } = useArticleEditor();
  useEffect(() => setPending(pending), [setPending, pending]);
  // Publish (ArticleActions) waits for a save while there's typing not saved.
  useEffect(() => setUnsaved(dirty), [setUnsaved, dirty]);

  const titleInput = (
    <textarea
      ref={titleField}
      form={ARTICLE_FORM}
      aria-label="Title"
      rows={1}
      value={title}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
        }
      }}
      onChange={(event) => {
        // One line, pasted too (Enter adds none above).
        setTitle(event.currentTarget.value.replace(/[\r\n]+/g, " "));
        setTitleChanged(true);
        titleChanges.current++;
      }}
      placeholder="Article title"
      required
      autoComplete="off"
      aria-invalid={state.error ? true : undefined}
      aria-describedby={state.error ? "article-error" : undefined}
      className={cn(
        BARE_TITLE,
        "resize-none text-3xl leading-tight font-semibold [field-sizing:content] placeholder:text-muted-foreground/70 sm:text-[2.25rem]",
      )}
    />
  );

  return (
    <form
      id={ARTICLE_FORM}
      {...keepingFields(action)}
      // Typing in the form's own fields: not in a dialog drawn from it elsewhere on the page (Edit with AI's prompt).
      onInput={(event) => event.currentTarget.contains(event.target as Node) && changed()}
      className={cn("docs-article-form w-full m-[0_auto] p-[32px_36px_56px] box-content max-w-[min(43rem,_calc(100%_-_72px))] pt-7 [&_>_[data-slot='field-group']]:gap-4", wide ? "max-w-[min(46rem,calc(100%_-_72px))]" : "max-w-[min(43rem,calc(100%_-_72px))]")}
    >
      {/* A new article's place, from the Settings panel (a saved one's panel saves it). */}
      {!article && <PlaceFields place={place} />}
      {/* The version this text was made on, and after a refusal the newest one shown beside it: the next save (merged
          by hand) goes on top of that, keeping Autopilot's edits to other parts. */}
      {opened && <input type="hidden" name="revision" value={base ?? ""} />}
      {(state.newest ?? seenSaved)?.revision && <input type="hidden" name="seen" value={(state.newest ?? seenSaved)!.revision!} />}
      {own && <input type="hidden" name="own" value={own} />}
      <FieldGroup key={shown}>
        {/* Written as it's published: the title, then the text, no boxes. */}
        <div className="docs-title-field flex flex-col gap-1 [&:has(textarea:only-child)]:flex [&:not(:has(textarea,_[role='alert'],_p,_#article-error))]:hidden">
          {/* A saved article's title is sent only once changed here (since it opened or last saved): one left alone keeps
              whatever it's renamed to meanwhile, and a change back to how it opened still counts. */}
          {(!opened || titleChanged) && <input type="hidden" name="title" value={title} />}
          {/* A line that wraps (a long title stays in sight on a phone), Enter doesn't add a line. */}
          {titleInput}
          {state.error && <FieldError id="article-error">{state.error}</FieldError>}
          {newer && dirty && !state.newest && !seenSaved && (
            <p className="text-sm text-muted-foreground">
              It was saved since you opened it. Your text is kept: save it to see whether anything needs merging.
            </p>
          )}
        </div>
        {state.newest ? <NewestVersion newest={state.newest} /> : seenSaved && <NewestVersion newest={seenSaved} merged />}
        {/* The form keeps typing not saved over the version the screenshots make, and says so (above): read again however it ends. */}
        {article && screenshots && (
          <ScreenshotLines
            projectSlug={projectSlug}
            poll={`/app/${projectSlug}/docs/${article.slug}/screenshots`}
            take={(shows) => saves.takeScreenshots(article.slug, shows)}
            screenshots={screenshots}
            canTake={canTakeScreenshots}
            dirty={dirty}
            keepsUnsaved
            className="rounded-xl bg-card p-4 text-sm text-card-foreground shadow-xs ring-1 ring-card-edge"
          />
        )}
        {!article && (
          <Field>
          <FieldLabel htmlFor="new-article-description">Search description</FieldLabel>
          <Textarea
            id="new-article-description"
            name="description"
            aria-describedby="new-article-description-hint"
            maxLength={300}
            placeholder="A short summary for search results"
            className="docs-new-description text-sm"
            rows={1}
          />
          <FieldDescription id="new-article-description-hint">Shows in search results and link previews.</FieldDescription>
          </Field>
        )}
        {!article && (
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span>Draft</span>
            <ArticlePlaceLine />
          </div>
        )}
        <RichEditor
          toolbarId="article-toolbar"
          toolbarEnd={<ArticleToolButtons />}
          findings={findings}
          bare
          profile="article"
          name="content"
          label="Article"
          placeholder="Explain it step by step. Type / for headings, lists and more."
          initial={opened?.content}
          // Every change counts, pasted or formatted too (they fire no input event).
          onChange={changed}
          uploads={mediaUrls ? { projectSlug, mediaUrls } : undefined}
          imageEditing={imageEditing && { ...imageEditing, title }}
          askAi={askAi && { projectSlug, kind: "article", paused: askAi.paused }}
        />
      </FieldGroup>
    </form>
  );
}

/**
 * The article's newest version beside the teammate's own text, after it changed since they opened it (Autopilot's edit
 * to the same part, or someone's save): their text stays in the editor, never replaced; they merge what they need by
 * hand, then save on top of it.
 */
function NewestVersion({ newest, merged = false }: { newest: NewestVersionData; merged?: boolean }) {
  return (
    <section aria-labelledby="newest-version" className="flex flex-col gap-2 rounded-xl border bg-muted/40 p-4">
      <h2 id="newest-version" className="text-base font-semibold">
        {merged
          ? newest.byAutopilot
            ? "Saved, with Autopilot's edit to another part"
            : "Saved, with a change since to another part"
          : newest.byAutopilot
            ? "The newest version, with Autopilot's edit"
            : "The newest version, saved since you opened it"}
      </h2>
      <p className="text-sm text-muted-foreground">
        {merged
          ? `Your save kept ${newest.byAutopilot ? "Autopilot's edit" : "a change saved since"} to another part, as saved here. What you typed while it saved is below, without it: Save again and yours is kept where you changed it, the rest as saved.`
          : "Your text below is as you left it. Copy what you need from this into it, then Save: yours is kept where you both changed it, and the rest of the newest version stays."}
      </p>
      {/* Scrolls: focusable, so it scrolls from the keyboard too. */}
      <div tabIndex={0} role="region" aria-label="Its text" className="max-h-96 overflow-y-auto rounded-lg border bg-background p-3">
        <p className="mb-2 font-semibold">{newest.title}</p>
        <RichText doc={newest.content} mediaUrls={newest.mediaUrls} className="rich-text text-sm" />
      </div>
    </section>
  );
}

/**
 * Unpublish is in the top bar's menu and Publish in the bar: once unpublishing is done, the bar's Publish (rendered
 * anew) takes the keyboard's focus, which the menu's button had.
 */
let focusPublishNext = false;

/** Publish, unpublish and delete an article; each asks first. */
export function ArticleActions({
  projectSlug,
  slug,
  title,
  published,
  part,
  readers = "",
  autopilotEdits = [],
}: {
  projectSlug: string;
  slug: string;
  title: string;
  published: boolean;
  /** Delete and Unpublish (behind the top bar's "More actions"), or Publish (in the bar). */
  part: "delete" | "publish";
  /** Publish's sentence on who can read it once it's published (publishReaders). */
  readers?: string;
  /** The ids of Autopilot's edits waiting in the draft as the page loaded: publishing it takes those live (and only those). */
  autopilotEdits?: string[];
}) {
  // Through tRPC in the page's save queue, behind the tree's moves and the rest (useArticleSaves).
  const saves = useArticleSaves(projectSlug);
  const router = useRouter();
  const moreFocus = useDocsMoreFocus();
  const [pending, startTransition] = useTransition();
  // Every save refreshes the page (the action's refresh), so these are the edits waiting now, as shown.
  const shown = autopilotEdits;
  // Typing not saved: the editor may not show the newest text (Autopilot's edits in it included), and publishing would
  // drop the typing anyway, so Publish asks for a save first.
  const unsaved = useContext(ArticleEditorContext)?.unsaved ?? false;
  // Publish / Unpublish: one dialog, closed once its action is done (an action doesn't close it), so focus goes back to
  // its button, which stays (as the other) when the article is published or unpublished.
  const [open, setOpen] = useState(false);
  // What the dialog was opened for: it says so till it's closed, though the article changes under it once it's done.
  const [unpublishing, setUnpublishing] = useState(published);
  const run = (action: () => Promise<ArticleActionResult>, done: string, unpublish = false) =>
    startTransition(async () => {
      // Set before it runs: the page it refreshes to may render the bar's Publish before this goes on.
      focusPublishNext = unpublish && !moreFocus;
      const result = await action();
      if (result.error) {
        focusPublishNext = false;
        toast.error(result.error);
        // Changed since (an edit landed): shown as it is now.
        router.refresh();
      } else {
        // Closed with the refresh it saved with (in this transition).
        inTransition(() => setOpen(false));
        toast.success(done);
      }
    });
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (part === "publish" && !published && focusPublishNext) {
      // After the dialog has closed and given its focus back (to its button, gone with the menu).
      const timer = setTimeout(() => {
        focusPublishNext = false;
        trigger.current?.focus();
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [part, published]);

  if (part === "delete") {
    return (
      <AlertDialog open={open} onOpenChange={setOpen}>
        <DropdownMenuItem variant="destructive" disabled={pending} onClick={() => setOpen(true)}>
          <Trash2Icon />
          Delete
        </DropdownMenuItem>
        <AlertDialogContent closeDisabled={pending} finalFocus={moreFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              {published ? "It's removed from your docs, and links to it stop working. " : ""}
              You can restore it from Recently deleted for 30 days.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={pending} focusableWhenDisabled onClick={() => run(() => saves.delete(slug), "Deleted")}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }
  const change = (next: boolean) => {
    if (next) {
      setUnpublishing(published);
    }
    setOpen(next);
  };
  return (
    <AlertDialog open={open} onOpenChange={change}>
      {published ? (
        // Unpublish is behind "More actions" with Delete; Publish is the bar's main button.
        <DropdownMenuItem disabled={pending} onClick={() => change(true)}>
          <EyeOffIcon />
          Unpublish
        </DropdownMenuItem>
      ) : (
        <AlertDialogTrigger
          render={<Button ref={trigger} disabled={pending} focusableWhenDisabled />}
          onClick={(event) => {
            if (unsaved) {
              event.preventBaseUIHandler();
              toast.error("Save your changes first");
            }
          }}
        >
          Publish
        </AlertDialogTrigger>
      )}
      <AlertDialogContent closeDisabled={pending} finalFocus={moreFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {unpublishing ? "Unpublish" : "Publish"} “{title}”?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {unpublishing ? (
              "Until you publish it again, readers can't open it and AI answers don't use it."
            ) : (
              <>
                {readers}
                {shown.length > 0 &&
                  (shown.length === 1
                    ? " It includes 1 edit Autopilot suggested; it goes live too."
                    : ` It includes ${shown.length} edits Autopilot suggested; they go live too.`)}
              </>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={pending}
            focusableWhenDisabled
            // The edits shown: one landing since refuses it.
            onClick={() => (unpublishing ? run(() => saves.unpublish(slug), "Unpublished", true) : run(() => saves.publish(slug, shown), "Published"))}
          >
            {unpublishing ? "Unpublish" : "Publish"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * Over a published article with unpublished changes: review them against the published version
 * (`diff`), publish them, or discard them.
 */
export function ArticleChanges({
  projectSlug,
  slug,
  savedAt,
  saved,
  diff,
  compact = false,
}: {
  compact?: boolean;
  projectSlug: string;
  slug: string;
  /** When the changes were saved (ISO): they're published or discarded only if nobody saved more since. */
  savedAt: string;
  /** The same, for people ("5 minutes ago"). */
  saved: string;
  diff: ReactNode;
}) {
  // Through tRPC in the page's save queue, behind the tree's moves and the rest (useArticleSaves).
  const saves = useArticleSaves(projectSlug);
  const [pending, startTransition] = useTransition();
  const [reviewing, setReviewing] = useState(false);
  const stateHost = useEditorSlot(compact ? "article-state-tools" : undefined);
  const run = (action: (slug: string, savedAt: string) => Promise<ArticleActionResult>, done: string) =>
    startTransition(async () => {
      const result = await action(slug, savedAt);
      if (result.error) {
        toast.error(result.error);
      } else {
        inTransition(() => setReviewing(false));
        toast.success(done);
      }
    });
  const publish = (
    <Button aria-label="Publish changes" disabled={pending} onClick={() => run(saves.publishChanges, "Changes published")}>
      {compact ? "Publish" : "Publish changes"}
    </Button>
  );

  const [discarding, setDiscarding] = useState(false);
  const dialogs = (
    <>
      <AlertDialog open={discarding} onOpenChange={setDiscarding}>
        {!compact && <AlertDialogTrigger render={<Button variant="ghost" disabled={pending} />}>Discard changes</AlertDialogTrigger>}
        <AlertDialogContent closeDisabled={pending}>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard changes?</AlertDialogTitle>
            <AlertDialogDescription>
              The article goes back to the published version. The changes stay in its history, so you can restore them.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={pending} onClick={() => run(saves.discardChanges, "Changes discarded")}>
              Discard changes
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Dialog open={reviewing} onOpenChange={setReviewing}>
        {!compact && <DialogTrigger render={<Button variant="outline" disabled={pending} />}>Review changes</DialogTrigger>}
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Review changes</DialogTitle>
            <DialogDescription>Against the published version: paragraphs taken out are struck through, new ones are highlighted.</DialogDescription>
          </DialogHeader>
          <div className="max-h-[60vh] overflow-y-auto">{diff}</div>
          <DialogFooter>
            <Button variant="outline" disabled={pending} onClick={() => setReviewing(false)}>
              Close
            </Button>
            {publish}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
  const controls = compact ? (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label="Manage unpublished changes"
          className="text-xs text-highlight-foreground cursor-pointer inline-flex items-center gap-1.5 px-2.5 py-0.5 bg-highlight rounded-full max-sm:gap-1 max-sm:px-2"
        >
          <span aria-hidden className="size-1.5 rounded-full bg-status-under-review" />
          {/* In a narrow editor its dot: the header's row keeps room for Publish and More actions. */}
          <span className="@max-[40rem]/editor:sr-only">Unpublished changes</span>
          <ChevronDownIcon aria-hidden className="size-3" />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-auto min-w-44">
          <DropdownMenuItem disabled={pending} onClick={() => setReviewing(true)}>
            <DiffIcon />
            Review changes
          </DropdownMenuItem>
          <DropdownMenuItem disabled={pending} onClick={() => setDiscarding(true)}>
            <Undo2Icon />
            Discard changes
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {dialogs}
    </>
  ) : (
    dialogs
  );

  return (
    // A strip in the state's colour (Unpublished changes: the highlight, as ArticleStateBadge), its actions on the right.
    <section
      role="region"
      aria-labelledby="article-changes-title"
      className={
        compact
          ? "docs-changes-actions relative"
          : "flex flex-col gap-3 rounded-xl bg-highlight px-4 py-3 ring-1 ring-highlight-foreground/25 sm:flex-row sm:items-center"
      }
    >
      <div className={compact ? "sr-only" : "flex min-w-0 flex-1 flex-col gap-0.5"}>
        <h2 id="article-changes-title" className="flex items-center gap-2 text-sm font-semibold">
          <span aria-hidden className="size-2 shrink-0 rounded-full bg-status-under-review" />
          Unpublished changes
        </h2>
        <p className="text-sm text-muted-foreground">Saved {saved}. Readers see the published version until you publish them.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {compact && publish}
        {stateHost ? createPortal(controls, stateHost) : !compact ? controls : null}
        {!compact && publish}
      </div>
    </section>
  );
}

/** Makes an earlier version the current one (saved as a new version), then opens the article. */
export function RestoreVersionButton({
  projectSlug,
  slug,
  revision,
  published,
}: {
  projectSlug: string;
  slug: string;
  revision: string;
  published: boolean;
}) {
  // Through tRPC in the page's save queue, behind the tree's moves and the rest (useArticleSaves).
  const saves = useArticleSaves(projectSlug);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // Restoring it takes out Autopilot's edits waiting in the changes: said, then restored (dismissing them) only if asked again.
  const [takesOut, setTakesOut] = useState<{ message: string; edits: string[] } | null>(null);
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) {
          setOpen(next);
          setTakesOut(null);
        }
      }}
    >
      <AlertDialogTrigger render={<Button variant="outline" size="sm" className="h-[27px] px-2 text-xs" disabled={pending} />}>Restore this version</AlertDialogTrigger>
      <AlertDialogContent closeDisabled={pending}>
        <AlertDialogHeader>
          <AlertDialogTitle>Restore this version?</AlertDialogTitle>
          {/* Announced when it changes to what the version takes out (the button's name changes with it). */}
          <AlertDialogDescription aria-live="polite">
            {takesOut?.message ?? (
              <>
                {published
                  ? "It replaces the current text as unpublished changes: readers see it once you publish them."
                  : "It replaces the draft's current text."}{" "}
                The current version stays in the history.
              </>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button
            disabled={pending}
            focusableWhenDisabled
            onClick={() =>
              startTransition(async () => {
                // The edits named, and only those: one landing meanwhile is named again.
                const result = await saves.restore(slug, revision, takesOut?.edits ?? []);
                if (result.confirm) {
                  setTakesOut(result.confirm);
                } else if (result.error) {
                  toast.error(result.error);
                } else {
                  inTransition(() => {
                    setOpen(false);
                    router.push(`/app/${projectSlug}/docs/${result.slug}`);
                  });
                  toast.success("Version restored");
                }
              })
            }
          >
            {takesOut ? "Restore and dismiss" : "Restore"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Brings a deleted article back as a draft (`revision` is its newest version, which says which article). */
export function RestoreDeletedButton({ projectSlug, slug, revision, title }: { projectSlug: string; slug: string; revision: string; title: string }) {
  // Through tRPC in the page's save queue, behind the tree's moves and the rest (useArticleSaves).
  const saves = useArticleSaves(projectSlug);
  const [pending, startTransition] = useTransition();
  // Restoring it takes out Autopilot's edits waiting in its changes: said in a dialog, then restored (dismissing those) only if asked again.
  const [takesOut, setTakesOut] = useState<{ message: string; edits: string[] } | null>(null);
  const restore = (dismiss: string[]) =>
    startTransition(async () => {
      // The edits named, and only those: one landing meanwhile is named again.
      const result = await saves.restore(slug, revision, dismiss);
      if (result.confirm) {
        setTakesOut(result.confirm);
      } else if (result.error) {
        toast.error(result.error);
      } else {
        inTransition(() => setTakesOut(null));
        toast.success(`Restored “${title}” as a draft`);
      }
    });
  return (
    <>
      <Button variant="outline" size="sm" disabled={pending} aria-label={`Restore “${title}”`} onClick={() => restore([])}>
        Restore
      </Button>
      <AlertDialog open={takesOut !== null} onOpenChange={(next) => !next && !pending && setTakesOut(null)}>
        <AlertDialogContent closeDisabled={pending}>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore “{title}”?</AlertDialogTitle>
            <AlertDialogDescription aria-live="polite">{takesOut?.message}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button disabled={pending} focusableWhenDisabled onClick={() => restore(takesOut?.edits ?? [])}>
              Restore and dismiss
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export type { GroupOption };

type CollectionSettings = {
  slug: string;
  name: string;
  description: string;
  /** The collection it's in, or null at the top level. */
  parent: string | null;
  /** Its Lucide icon's name, and whether the installed Lucide has it. */
  icon: string | null;
  knownIcon: boolean;
};

/** A new collection's name (with `error`, a refused save's), icon and description, as form fields. */
function CollectionFields({ id, error }: { id: string; error?: string }) {
  return (
    <>
      {/* Its icon beside its name, as the tree shows them. */}
      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor={`collection-name-${id}`}>Name and icon</FieldLabel>
        <div className="flex items-center gap-2">
          <IconField compact defaultValue={null} />
          <Input id={`collection-name-${id}`} name="name" placeholder="Getting started" required aria-invalid={error ? true : undefined} />
        </div>
        {error && <FieldError>{error}</FieldError>}
      </Field>
      <Field>
        <FieldLabel htmlFor={`collection-description-${id}`}>Description</FieldLabel>
        <Textarea id={`collection-description-${id}`} name="description" rows={2} maxLength={300} placeholder="Optional, shown in your docs" />
      </Field>
    </>
  );
}

/** A form's "Parent collection" picker (`parent`, empty for the top level), from `parents`. */
function ParentField({
  id,
  parents,
  value,
  onValueChange,
  row = false,
}: {
  id: string;
  parents: CollectionOption[];
  value: string | null;
  onValueChange: (value: string | null) => void;
  /** A settings card's row (SettingRow), in place of a dialog's field. */
  row?: boolean;
}) {
  const items = [{ value: null, label: "None (top level)" }, ...parents.map((c) => ({ value: c.slug, label: c.name }))];
  const select = (
    <Select name="parent" items={items} value={value} onValueChange={(next) => onValueChange(next as string | null)}>
      <SelectTrigger className={row ? "w-full @min-[34rem]/settings:w-72" : "w-full"} aria-labelledby={`${id}-parent-label`}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value ?? ""} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  return row ? (
    <SettingRow label={<span id={`${id}-parent-label`}>Parent collection</span>}>{select}</SettingRow>
  ) : (
    <Field>
      <FieldLabel id={`${id}-parent-label`}>Parent collection</FieldLabel>
      {select}
    </Field>
  );
}

/** A Save button at the end of a form on a page, off while it saves. */
function SaveButton({ pending }: { pending: boolean }) {
  return (
    <div className="flex justify-end">
      <Button type="submit" disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </Button>
    </div>
  );
}

/**
 * A collection's settings page: its name, icon, description and the collection it's in (`parents`: where it can
 * go), then who can read it (AccessForm's choices, as dropdowns; "Inherit" says what the parent picked lets read, or its tab `tab`), all saved by one Save.
 */
export function CollectionSettingsForm({
  projectSlug,
  collection,
  parents,
  access,
  path,
  tab,
  tabName,
  backHref,
  level,
}: {
  projectSlug: string;
  collection: CollectionSettings;
  parents: CollectionOption[];
  access: AccessChoices;
  path: string;
  tab: string | null;
  /** Its tab's name, for "Inherit from …" at the top level. */
  tabName: string | null;
  /** The collection's page, Cancel's. */
  backHref: string;
  level: { access: Access; groups: string[]; noAccess: WithoutAccess };
}) {
  const saves = useDocsSaves(projectSlug);
  const actionsHost = useEditorSlot("collection-actions");
  const nameId = `collection-name-${collection.slug}`;
  const descriptionId = `collection-description-${collection.slug}`;
  const [descriptionLength, setDescriptionLength] = useState(collection.description.length);
  const [parent, setParent] = useState(collection.parent);
  const [reading, setReading] = useState(level);
  // "Inherit" says from where: the parent picked, else its tab, else the docs.
  const inheritsFrom = (parent ? parents.find((c) => c.slug === parent)?.name : null) ?? tabName ?? "your docs";
  const above = parent ?? tab ?? "";
  // The fields the person changed here since the form opened or last saved: a save sends only those (one set back
  // as it was too), never one left alone, so it doesn't undo a change made elsewhere; a refresh keeps what's typed.
  const touched = useRef(new Set<string>());
  const [unsaved, setUnsaved] = useState(0);
  const mark = (name: string) => {
    touched.current.add(name);
    setUnsaved(touched.current.size);
  };
  const [state, action, pending] = useActionState<FormState, FormData>(async (prev, formData) => {
    const sent = new Set(touched.current);
    // Groups go with "Specific groups": both, or neither.
    if (sent.has("access") || sent.has("groups")) {
      sent.add("access").add("groups");
    }
    for (const key of ["name", "description", "icon", "parent", "access", "groups", "noAccess"]) {
      if (!sent.has(key)) {
        formData.delete(key);
      }
    }
    // Cleared as it's sent, so a field changed while it saves is marked anew; back if it fails.
    sent.forEach((key) => touched.current.delete(key));
    const result = await saves.saveCollection(collection.slug, formData);
    if (result.error) {
      sent.forEach((key) => touched.current.add(key));
    } else {
      toast.success("Collection saved");
    }
    setUnsaved(touched.current.size);
    return result;
  }, {});
  return (
    <form
      id="collection-settings"
      {...keepingFields(action)}
      onChange={(event) => {
        // A field the person typed in or picked (by its name; the icon, the parent and who can read say so themselves).
        const name = (event.target as Element).getAttribute("name");
        if (name) {
          mark(name);
        }
      }}
      className="flex flex-col gap-7"
    >
      <div role="region" aria-labelledby="collection-details-title">
        <SettingsCard title={<span id="collection-details-title">Details</span>}>
          <SettingRow label="Name" htmlFor={nameId}>
            <div className="flex w-full flex-col gap-1.5 @min-[34rem]/settings:w-72">
              <Input
                id={nameId}
                name="name"
                defaultValue={collection.name}
                placeholder="Getting started"
                required
                aria-invalid={state.error ? true : undefined}
                aria-describedby={state.error ? `${nameId}-error` : undefined}
              />
              {state.error && <FieldError id={`${nameId}-error`}>{state.error}</FieldError>}
            </div>
          </SettingRow>
          <SettingRow inline label="Icon">
            <IconField compact named defaultValue={collection.icon} known={collection.knownIcon} onChange={() => mark("icon")} />
          </SettingRow>
          <SettingBlock className="gap-2">
            <div className="flex items-baseline justify-between gap-3">
              <label htmlFor={descriptionId} className="font-medium">
                Description
              </label>
              <small className="text-xs text-muted-foreground tabular-nums">{descriptionLength} / 300</small>
            </div>
            <Textarea
              id={descriptionId}
              name="description"
              rows={2}
              maxLength={300}
              onChange={(event) => setDescriptionLength(event.target.value.length)}
              defaultValue={collection.description}
              placeholder="Optional, shown in your docs"
            />
          </SettingBlock>
          <ParentField
            row
            id={`collection-${collection.slug}`}
            parents={parents}
            value={parent}
            onValueChange={(next) => {
              mark("parent");
              setParent(next);
            }}
          />
        </SettingsCard>
      </div>
      <div role="region" aria-labelledby="collection-access-title">
        <SettingsCard title={<span id="collection-access-title">Access</span>}>
          <WhoCanRead
            rows
            id={`collection-access-${collection.slug}`}
            projectSlug={projectSlug}
            groups={access.groups}
            inherit={{
              label: `Inherit from ${inheritsFrom}`,
              description: access.inherits[above] ?? access.inherits[""]!,
              shows: access.shows[above] ?? "hide",
            }}
            control={{
              value: reading,
              // A dropdown's pick has no change event of its own to say which field it was.
              onChange: (next) => {
                (["access", "groups", "noAccess"] as const).filter((key) => next[key] !== reading[key]).forEach(mark);
                setReading(next);
              },
            }}
            preview={previewUrl(access, path)}
          />
        </SettingsCard>
      </div>
      {actionsHost &&
        createPortal(
          <>
            {unsaved > 0 && <span className="mr-auto inline-flex items-center gap-1.5 text-xs text-highlight-foreground"><span aria-hidden className="size-1 rounded-full bg-status-under-review" />{unsaved} unsaved {unsaved === 1 ? "change" : "changes"}</span>}
            <Link href={backHref} className="docs-cancel p-[6px_8px] text-[13px] text-muted-foreground">
              Cancel
            </Link>
            <Button type="submit" form="collection-settings" disabled={pending}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </>,
          actionsHost,
        )}
    </form>
  );
}

/**
 * A tab's page's Access: who can read it and what people without access see, with "Preview as a reader"
 * (`path`: its page in the portal). `above` is the level it inherits from ("" for a tab), `level` what it has now.
 */
export function AccessForm({
  projectSlug,
  slug,
  path,
  access,
  above,
  level,
}: {
  projectSlug: string;
  slug: string;
  path: string;
  access: AccessChoices;
  above: string;
  level: { access: Access; groups: string[]; noAccess: WithoutAccess };
}) {
  const saves = useDocsSaves(projectSlug);
  const [state, action, pending] = useActionState<FormState, FormData>(async (prev, formData) => {
    const result = await saves.saveTab(slug, formData);
    if (!result.error) {
      toast.success("Tab saved");
    }
    return result;
  }, {});
  return (
    <form {...keepingFields(action)}>
      <FieldGroup>
        <WhoCanRead
          id={`tab-access-${slug}`}
          projectSlug={projectSlug}
          groups={access.groups}
          inherit={{ label: "Inherit", description: access.inherits[above] ?? access.inherits[""]!, shows: access.shows[above] ?? "hide" }}
          defaultAccess={level.access}
          defaultGroups={level.groups}
          defaultNoAccess={level.noAccess}
          preview={previewUrl(access, path)}
        />
        {state.error && <FieldError>{state.error}</FieldError>}
        <SaveButton pending={pending} />
      </FieldGroup>
    </form>
  );
}

/**
 * Adds a collection, at the top level (of a tab, with tabs) or in one of `parents`: the dialog a
 * "+" menu opens (`open`), starting where it was opened.
 */
export function CollectionDialog({
  projectSlug,
  parents,
  tabs,
  access,
  open,
  onOpenChange,
  defaultParent,
  defaultTab,
}: {
  projectSlug: string;
  /** For "Who can read": the project's groups, and what each tab and collection lets read. */
  access: AccessChoices;
  /** The collections a new one can go in (the ones less than 5 levels deep), named with the ones they're in. */
  parents: CollectionOption[];
  /** The tabs a new top-level one can go in, the first by default. */
  tabs: CollectionOption[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Where it goes to start with: in collection `defaultParent`, else at the top level of tab `defaultTab`. */
  defaultParent: string | null;
  defaultTab?: string;
}) {
  const saves = useDocsSaves(projectSlug);
  const [state, action, pending] = useActionState<FormState, FormData>(async (prev, formData) => {
    const result = await saves.saveCollection(null, formData);
    if (!result.error) {
      // Closed in a transition, so it commits with the save's refresh (a close straight after the await lands first).
      inTransition(() => onOpenChange(false));
      toast.success("Collection added");
    }
    return result;
  }, {});
  const tabItems = tabs.map((s) => ({ value: s.slug, label: s.name }));
  // Its place, as picked: it inherits from there.
  const [parent, setParent] = useState<string | null>(defaultParent);
  const [tab, setTab] = useState<string | null>(defaultTab ?? tabItems[0]?.value ?? null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] gap-5 overflow-y-auto p-5 sm:max-w-md sm:p-6">
        <DialogHeader>
          <DialogTitle className="text-xl font-semibold">New collection</DialogTitle>
        </DialogHeader>
        <form {...keepingFields(action)}>
          <FieldGroup>
            <CollectionFields id="new" error={state.error} />
            {parents.length > 0 && <ParentField id="collection" parents={parents} value={parent} onValueChange={setParent} />}
            {tabItems.length > 0 && (
              <Field>
                <FieldLabel id="collection-tab-label">Tab</FieldLabel>
                <Select name="tab" items={tabItems} value={tab} onValueChange={(value) => setTab(value as string | null)}>
                  <SelectTrigger className="w-full" aria-labelledby="collection-tab-label">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {tabItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {parents.length > 0 && <FieldDescription>A collection inside another is in that one&apos;s tab.</FieldDescription>}
              </Field>
            )}
            <WhoCanRead
              id="collection-access-new"
              projectSlug={projectSlug}
              groups={access.groups}
              inherit={{
                label: "Inherit",
                description: access.inherits[parent ?? tab ?? ""] ?? access.inherits[""]!,
                shows: access.shows[parent ?? tab ?? ""] ?? "hide",
              }}
            />
            <DialogFooter className="-mx-5 -mb-5 mt-1 bg-transparent px-5 pt-4 pb-5 sm:-mx-6 sm:-mb-6 sm:px-6 sm:pb-6">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending}>
                {pending ? "Creating…" : "Create collection"}
              </Button>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteCollectionButton({
  projectSlug,
  slug,
  name,
  hasChildren = false,
  standalone = false,
}: {
  projectSlug: string;
  slug: string;
  name: string;
  /** It has collections in it, which move up a level. */
  hasChildren?: boolean;
  standalone?: boolean;
}) {
  const saves = useDocsSaves(projectSlug);
  const moreFocus = useDocsMoreFocus();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      {standalone ? (
        <AlertDialogTrigger render={<Button variant="destructive" size="sm" aria-label="Delete collection" disabled={pending} />}><Trash2Icon />Delete</AlertDialogTrigger>
      ) : (
        <DropdownMenuItem variant="destructive" disabled={pending} onClick={() => setOpen(true)}>
          <Trash2Icon />
          Delete
        </DropdownMenuItem>
      )}
      <AlertDialogContent closeDisabled={pending} finalFocus={moreFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {name}?</AlertDialogTitle>
          <AlertDialogDescription>
            Its articles stay, without a collection.{hasChildren && " The collections in it move up a level, in its place."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const result = await saves.deleteCollection(slug);
                if (result.error) {
                  toast.error(result.error);
                } else {
                  toast.success(`${name} deleted`);
                }
              })
            }
          >
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** What a tab's path shows (see tabs.update), as the tab's settings offer it, with a sketch of each. */
const LANDING_CHOICES: { value: DocsLanding; name: string; description: string; sketch: ReactNode }[] = [
  {
    value: "overview",
    name: "Overview",
    description: "A card per collection",
    sketch: (
      <>
        <span className="h-2 w-full rounded-sm bg-background" />
        <span className="grid grid-cols-3 gap-1">
          {[0, 1, 2].map((i) => (
            <span key={i} className="h-5 rounded-sm border border-primary/40 bg-background" />
          ))}
        </span>
      </>
    ),
  },
  {
    value: "first",
    name: "First item",
    description: "Follows the tab's order",
    sketch: (
      <span className="flex h-full gap-1.5">
        <span className="flex w-1/4 flex-col gap-1">
          <span className="h-1.5 rounded-sm bg-primary/60" />
          <span className="h-1.5 rounded-sm bg-background" />
          <span className="h-1.5 rounded-sm bg-background" />
        </span>
        <span className="flex flex-1 flex-col gap-1">
          <span className="h-2 w-2/3 rounded-sm bg-foreground/30" />
          <span className="h-1.5 rounded-sm bg-background" />
          <span className="h-1.5 w-5/6 rounded-sm bg-background" />
        </span>
      </span>
    ),
  },
  {
    value: "page",
    name: "A page you choose",
    description: "Any article or collection here",
    sketch: (
      <span className="flex h-full gap-1.5">
        <span className="flex w-1/4 flex-col gap-1">
          <span className="h-1.5 rounded-sm bg-background" />
          <span className="h-1.5 rounded-sm bg-background" />
          <span className="h-1.5 rounded-sm bg-primary/60" />
        </span>
        <span className="flex flex-1 flex-col gap-1">
          <span className="h-2 w-2/3 rounded-sm bg-foreground/30" />
          <span className="h-1.5 rounded-sm bg-background" />
          <span className="h-1.5 w-5/6 rounded-sm bg-background" />
        </span>
      </span>
    ),
  },
];

/** A tab, with its settings: what its path shows and the pages it can show (its collections and articles). */
export type TabSettings = CollectionOption & {
  landing: DocsLanding;
  landingPage: string | null;
  /** Who can read it, with its groups' keys (for access "groups"). */
  access: Access;
  groups: string[];
  pages: { collections: CollectionOption[]; articles: { slug: string; title: string; published: boolean }[] };
};

/**
 * A tab's address (`home`: the first tab's is /docs) and what its path shows, as form fields
 * (`landing`, and `landingPage` for a page picked from the tab's).
 */
function TabLandingFields({ id, tab, home }: { id: string; tab: TabSettings; home: boolean }) {
  const [landing, setLanding] = useState(tab.landing);
  const pageItems = [
    ...tab.pages.collections.map((c) => ({ value: c.slug, label: c.name })),
    ...tab.pages.articles.map((a) => ({ value: a.slug, label: a.published ? a.title : `${a.title} (draft)` })),
  ];
  return (
    <>
      <Field>
        <FieldLabel htmlFor={`tab-address-${id}`}>Address</FieldLabel>
        <Input id={`tab-address-${id}`} readOnly value={home ? "/docs" : `/docs/${tab.slug}`} className="font-mono" />
        <FieldDescription>{home ? "Your docs' home: the first tab is at /docs." : "It follows the name."}</FieldDescription>
      </Field>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">Landing page</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {LANDING_CHOICES.map((choice) => (
            <label
              key={choice.value}
              className="flex cursor-pointer flex-col gap-2 rounded-xl border p-3 transition-colors has-checked:border-primary has-checked:bg-primary/5 has-focus-visible:ring-2 has-focus-visible:ring-ring"
            >
              <input
                type="radio"
                name="landing"
                value={choice.value}
                checked={landing === choice.value}
                onChange={() => setLanding(choice.value)}
                className="sr-only"
              />
              <span aria-hidden className="flex h-14 flex-col gap-1.5 rounded-md bg-muted p-2">
                {choice.sketch}
              </span>
              <span className="text-sm font-medium">{choice.name}</span>
              <span className="text-xs text-muted-foreground">{choice.description}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {landing === "page" && (
        <Field>
          <FieldLabel id={`tab-page-${id}`}>Page</FieldLabel>
          {pageItems.length > 0 ? (
            <Select name="landingPage" items={pageItems} defaultValue={tab.landingPage}>
              <SelectTrigger className="w-full" aria-labelledby={`tab-page-${id}`}>
                <SelectValue placeholder="Pick an article or collection" />
              </SelectTrigger>
              <SelectContent>
                {tab.pages.collections.length > 0 && (
                  <SelectGroup>
                    <SelectLabel>Collections</SelectLabel>
                    {pageItems.slice(0, tab.pages.collections.length).map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                )}
                {tab.pages.articles.length > 0 && (
                  <SelectGroup>
                    <SelectLabel>Articles</SelectLabel>
                    {pageItems.slice(tab.pages.collections.length).map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                )}
              </SelectContent>
            </Select>
          ) : (
            <FieldDescription>This tab has no articles or collections yet.</FieldDescription>
          )}
          <FieldDescription>Readers who can&apos;t read it (a draft, or a collection for some groups) get the overview.</FieldDescription>
        </Field>
      )}
    </>
  );
}

/** A tab page's Settings: its name, address and landing page (`home`: it's the first tab). */
export function TabSettingsForm({ projectSlug, tab, home }: { projectSlug: string; tab: TabSettings; home: boolean }) {
  const saves = useDocsSaves(projectSlug);
  const [state, action, pending] = useActionState<FormState, FormData>(async (prev, formData) => {
    const result = await saves.saveTab(tab.slug, formData);
    if (!result.error) {
      toast.success("Tab saved");
    }
    return result;
  }, {});
  return (
    <form {...keepingFields(action)}>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={`tab-name-${tab.slug}`}>Name</FieldLabel>
          <Input id={`tab-name-${tab.slug}`} name="name" defaultValue={tab.name} placeholder="Guides" maxLength={40} required />
        </Field>
        <TabLandingFields id={tab.slug} tab={tab} home={home} />
        {state.error && <FieldError>{state.error}</FieldError>}
        <SaveButton pending={pending} />
      </FieldGroup>
    </form>
  );
}

/** "New tab": adds one, after the others (`first`: the first one, which takes the collections there are, as the dialog says). */
export function TabDialog({ projectSlug, first = false, open: controlledOpen, onOpenChange, renderTrigger = true }: { projectSlug: string; first?: boolean; open?: boolean; onOpenChange?: (open: boolean) => void; renderTrigger?: boolean }) {
  const saves = useDocsSaves(projectSlug);
  const [ownOpen, setOwnOpen] = useState(false);
  const open = controlledOpen ?? ownOpen;
  const setOpen = onOpenChange ?? setOwnOpen;
  const [state, action, pending] = useActionState<FormState, FormData>(async (prev, formData) => {
    const result = await saves.saveTab(null, formData);
    if (!result.error) {
      // Closed in a transition, so it commits with the save's refresh (a close straight after the await lands first).
      inTransition(() => setOpen(false));
      toast.success("Tab added");
    }
    return result;
  }, {});
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {renderTrigger && <DialogTrigger render={<Button variant="ghost" size="sm" className="justify-start text-sm font-normal" />}>
        <PlusIcon aria-hidden className="text-muted-foreground" />
        New tab
      </DialogTrigger>}
      <DialogContent finalFocus={renderTrigger ? undefined : () => Array.from(document.querySelectorAll<HTMLElement>(".docs-tab-switcher")).find((element) => element.getClientRects().length > 0)}>
        <form {...keepingFields(action)}>
          <DialogHeader>
            <DialogTitle>New tab</DialogTitle>
            <DialogDescription>
              Tabs sit at the top of your docs, each with its own collections
              {first ? ". Your collections go in this first one, and you can move them to the next ones." : "."}
            </DialogDescription>
          </DialogHeader>
          <FieldGroup className="my-4">
            <Field data-invalid={state.error ? true : undefined}>
              <FieldLabel htmlFor="tab-name-new">Name</FieldLabel>
              <Input id="tab-name-new" name="name" placeholder="Guides" maxLength={40} required aria-invalid={state.error ? true : undefined} />
              {state.error && <FieldError>{state.error}</FieldError>}
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="submit" disabled={pending}>
              Add tab
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteTabButton({
  projectSlug,
  tab,
  movesTo,
}: {
  projectSlug: string;
  tab: CollectionOption;
  /** The tab its collections go to (null: it's the last one). */
  movesTo: string | null;
}) {
  const saves = useDocsSaves(projectSlug);
  const moreFocus = useDocsMoreFocus();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <DropdownMenuItem variant="destructive" disabled={pending} aria-label={`Delete ${tab.name}`} onClick={() => setOpen(true)}>
        <Trash2Icon />
        Delete
      </DropdownMenuItem>
      <AlertDialogContent closeDisabled={pending} finalFocus={moreFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {tab.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            {movesTo
              ? `Its collections move to ${movesTo}, with their articles. They keep who can read them.`
              : "It's the last tab, so your docs go back to one page with all your collections. They keep who can read them."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const result = await saves.deleteTab(tab.slug);
                if (result.error) {
                  toast.error(result.error);
                } else {
                  toast.success(`${tab.name} deleted`);
                }
              })
            }
          >
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** "Dismiss" on a gap or a failed search in the insights: hides the question (from Home too) until someone asks it again. */
export function DismissGapButton({ projectSlug, question }: { projectSlug: string; question: string }) {
  const [pending, startTransition] = useTransition();
  const { client, save } = useRefreshingSave();
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={`Dismiss “${question}”`}
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await save(() => client.docs.dismissGap.mutate({ project: projectSlug, question }));
          if (result.error) {
            toast.error(result.error);
          } else {
            toast.success("Dismissed");
          }
        })
      }
    >
      Dismiss
    </Button>
  );
}
