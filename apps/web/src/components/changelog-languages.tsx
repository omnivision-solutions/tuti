"use client";

import type { Doc, MediaUrls } from "@tuti/content";
import type { Editor } from "@tiptap/react";
import { TRPCClientError } from "@trpc/client";
import { cn } from "cn";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { type FormEvent, type RefObject, useLayoutEffect, startTransition as inTransition, type TransitionStartFunction, useActionState, useContext, useEffect, useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { EDITOR_SCROLL, EDITOR_TITLE, EDITOR_TOOLBAR, editorColumn } from "@/components/article-editor-layout";
import { ArticleLanguageRow } from "@/components/article-language-row";
import { ChangelogSaveButton, ChangelogSavingContext } from "@/components/changelog";
import { errorMessage, useInOrder, useTRPCClient } from "@/components/trpc";
import { pillClass } from "@/components/filter-pills";
import { BARE_TITLE, RichEditor } from "@/components/rich-editor";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FieldError, FieldGroup } from "@/components/ui/field";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { useEditorSlot } from "@/components/use-editor-slot";
import { sectionName, type VersionState } from "@/lib/changelog-versions";
import { keepingFields } from "@/lib/forms";
import type { FormState } from "@/server/form-state";

/**
 * A changelog entry's languages in its editor (docs/plan.md L16): the language pill in the top bar, the sidebar's
 * Languages, and the form a version in another language is written in.
 */


const STATES: Record<VersionState, { label: string; dot: string }> = {
  default: { label: "Default", dot: "bg-primary" },
  current: { label: "Up to date", dot: "bg-primary" },
  written: { label: "Written by your team", dot: "bg-primary" },
  translating: { label: "Translating…", dot: "bg-status-under-review" },
  waiting: { label: "Can't translate yet", dot: "bg-destructive" },
  behind: { label: "Default language changed", dot: "bg-status-under-review" },
  setting: { label: "Product setting changed", dot: "bg-status-under-review" },
  unwritten: { label: "Not written", dot: "bg-muted-foreground" },
};

/** One of an entry's languages: the default first, its editor's address in each (`href`). */
export type EntryLanguage = { code: string; name: string; state: VersionState; href: string };

/** What a state says, the default language named where its text changed. */
const stateLabel = (state: VersionState, defaultName: string) => (state === "behind" ? `${defaultName} changed` : STATES[state].label);

const Dot = ({ state }: { state: VersionState }) => <span aria-hidden className={cn("size-2 shrink-0 rounded-full", STATES[state].dot)} />;

/** The top bar's pill: the language shown ("English ▾"), a menu of the entry's languages with where each stands. */
export function ChangelogLanguagePill({ languages, current }: { languages: EntryLanguage[]; current: string }) {
  const shown = languages.find((language) => language.code === current) ?? languages[0]!;
  const defaultName = languages[0]!.name;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={`Language: ${shown.name}`} className={pillClass(false)}>
        <span className="truncate">{shown.name}</span>
        <ChevronDownIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-auto min-w-64">
        {languages.map((language) => (
          <DropdownMenuItem key={language.code} render={<Link href={language.href} aria-current={language.code === shown.code ? "page" : undefined} />}>
            <Dot state={language.state} />
            {language.name}
            <span className="ml-auto pl-4 text-xs text-muted-foreground">{stateLabel(language.state, defaultName)}</span>
            <CheckIcon aria-hidden className={language.code === shown.code ? "text-primary" : "invisible"} />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The sidebar's Languages: each of the entry's other languages with its dot and where it stands, a link to its version. */
export function ChangelogLanguageList({ languages, current }: { languages: EntryLanguage[]; current: string }) {
  const defaultName = languages[0]!.name;
  return (
    <section aria-labelledby="entry-languages" className="flex flex-col gap-2">
      <h2 id="entry-languages" className="group-label">
        Languages
      </h2>
      <ul className="flex flex-col gap-1">
        {languages.slice(1).map((language) => (
          <li key={language.code}>
            <Link
              href={language.href}
              aria-current={language.code === current ? "page" : undefined}
              className="-mx-1.5 flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 hover:bg-muted aria-[current=page]:bg-muted"
            >
              <Dot state={language.state} />
              <span className="truncate">{language.name}</span>
              <span className="ml-auto shrink-0 text-xs text-muted-foreground">{stateLabel(language.state, defaultName)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The form a version is written in (the pill's other languages): its Save is in the top bar (`form`). */
export const VERSION_FORM = "changelog-version";

export type VersionView = {
  code: string;
  name: string;
  state: VersionState;
  keepUpToDate: boolean;
  /** For changelog.saveTranslation: a save from an older read is refused. */
  version: string;
  /** Why it can't be translated yet, if it can't. */
  waiting: string | null;
  title: string;
  /** Its text; the default language's while it has none yet (not written, or its first translation still to come), to write over. */
  content: Doc;
  /** `title` and `content` are its own (false: the default language's, shown in their place). */
  own: boolean;
  /** An article version's unpublished changes (its top bar says so). */
  draft?: boolean;
  /** An article version is out on the help center (a draft on top or not). */
  published?: boolean;
};

/** Which kind of page a version is of: a changelog entry's is translated whole; an article's by section (L11). */
export type VersionKind = "changelog" | "article";

/** The one line over a changelog entry's version's text: where it stands, and what saving does. */
function versionLine(view: VersionView, defaultName: string) {
  switch (view.state) {
    case "current":
      return `Translated automatically from ${defaultName}. Saving your edits turns off Keep up to date.`;
    case "translating":
      return `Translating from ${defaultName}…`;
    case "waiting":
      return `Can't translate it yet: ${view.waiting}.`;
    case "behind":
      return `${defaultName} changed since this was saved.`;
    case "setting":
      return `"Our product is available in ${view.name}" changed since this was saved.`;
    case "unwritten":
      return `Not written yet: it starts as the ${defaultName} text.`;
    default:
      return null;
  }
}

/** An article version's words in the editor's language row: one short line on where it stands. */
function articleLine(view: VersionView, defaultName: string) {
  switch (view.state) {
    case "current":
      return `Translated from ${defaultName}`;
    case "translating":
      return `Translating from ${defaultName}…`;
    case "waiting":
      return `Can't translate yet: ${view.waiting}`;
    case "setting":
      return `"Available in ${view.name}" changed`;
    case "unwritten":
      // A draft saved and not published yet, or nothing yet.
      return view.own ? "Not published yet" : `Not written yet: starts as ${defaultName}`;
    default:
      return "Edited by hand";
  }
}

/** What a version form hands on to the one the page's next read mounts: its unsaved title and text, and the token they go from. */
type Carried = { title: string; content: Doc; token: string; mediaUrls: MediaUrls };

/**
 * A version's editor: one per language (the page keys it so), holding what's typed and not saved across the form it shows,
 * which is mounted afresh for each read with new text (`formKey`): every read goes through the editor's own checks (text it
 * can't read stays read-only, images from their addresses), and typing survives it.
 */
export function ChangelogVersionEditor({ formKey, ...props }: Omit<Parameters<typeof ChangelogVersionForm>[0], "drafts"> & { formKey: string }) {
  const [drafts] = useState(draftStore);
  const scroller = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  // Where the text was scrolled to, and how tall it was, as last seen (not while held, below).
  const kept = useRef({ top: 0, height: 0 });
  useEffect(() => {
    const inner = column.current;
    if (!inner) return;
    const sized = new ResizeObserver(() => {
      if (!inner.style.minHeight) kept.current.height = inner.offsetHeight;
    });
    sized.observe(inner);
    return () => sized.disconnect();
  }, []);
  // A read with new text mounts the form afresh, its editor empty for a render (the text comes once it's made): the column
  // is held at its height meanwhile, so the browser doesn't pull the scroll back to fit, and let go once the text is in
  // (or after a second: shorter text then scrolls up as far as it must).
  useLayoutEffect(() => {
    const inner = column.current;
    const box = scroller.current;
    if (!inner || !box || kept.current.height === 0) return;
    const { top, height } = kept.current;
    inner.style.minHeight = `${height}px`;
    box.scrollTop = top;
    const form = inner.firstElementChild;
    const grown = new ResizeObserver(() => {
      if (form && form.getBoundingClientRect().height >= height) release();
    });
    const timer = setTimeout(() => release(), 1000);
    function stop() {
      grown.disconnect();
      clearTimeout(timer);
      inner!.style.minHeight = "";
    }
    function release() {
      stop();
      // Grown meanwhile (unrecorded while held): its height now, for the next save's hold. (Not when the next read
      // replaces the form: then the column holds its new, empty form.)
      kept.current.height = inner!.offsetHeight;
    }
    if (form) grown.observe(form);
    return stop;
  }, [formKey]);
  const form = <ChangelogVersionForm key={formKey} {...props} drafts={drafts} />;
  if (props.kind !== "article") {
    return form;
  }
  // An article's: the frame (article-editor-layout.ts) stays mounted across the reads that remount the form, so the text
  // keeps its scroll after a save; the form puts its tools in the toolbar and its line in the row (VERSION_LINE).
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div id="article-toolbar" className={EDITOR_TOOLBAR} />
      <ArticleLanguageRow languages={props.languages} current={props.view.code} manage={props.manageLanguages ?? false}>
        <div id={VERSION_LINE} className="flex min-w-0 flex-1 items-center gap-2" />
      </ArticleLanguageRow>
      <div ref={scroller} onScroll={(event) => (kept.current.top = event.currentTarget.scrollTop)} className={EDITOR_SCROLL}>
        <div ref={column}>{form}</div>
      </div>
    </div>
  );
}

/** Where an article version's form puts its line in the language row (ChangelogVersionEditor). */
const VERSION_LINE = "article-version-line";

/** A changelog entry's version editor (its page's language pill): its Save and Keep up to date through /api/trpc. */
export function ChangelogEntryVersionEditor({
  number,
  language,
  ...props
}: Omit<Parameters<typeof ChangelogVersionEditor>[0], "save" | "keep"> & { number: number; language: string }) {
  return <ChangelogVersionEditor {...props} {...useVersionSaves(props.projectSlug, number, language)} />;
}

/**
 * An entry's version's Save and Keep up to date through /api/trpc (changelog.saveTranslation): one at a time with the
 * page's other saves (useInOrder), refused in the operation's words, and the page read again before each returns, inside
 * the save's own action or transition, so what it changed shows with what the form makes of the answer. Refused as
 * changed meanwhile, Keep up to date says so (`changed`): the editor reads the page again, or keeps what's typed.
 */
function useVersionSaves(projectSlug: string, number: number, language: string): VersionActions {
  const client = useTRPCClient();
  const inOrder = useInOrder();
  const router = useRouter();
  const target = { project: projectSlug, number, language: language as Parameters<typeof client.changelog.saveTranslation.mutate>[0]["language"] };
  const said = (error: unknown) => ({ error: errorMessage(error, "Couldn't reach Tuti. Try again.") });
  return {
    save: (_state, formData) =>
      inOrder(() =>
        client.changelog.saveTranslation.mutate({
          ...target,
          title: String(formData.get("title") ?? ""),
          content: formData.get("content") || undefined,
          version: String(formData.get("version") ?? ""),
        }),
      ).then(({ version }) => {
        router.refresh();
        // What it says now: the form's next save goes from it (its text may be unchanged, so it isn't loaded again).
        return { version };
      }, said),
    keep: (on, version) =>
      inOrder(() => client.changelog.saveTranslation.mutate({ ...target, keepUpToDate: on, version })).then(
        (saved) => {
          router.refresh();
          return { version: saved.version };
        },
        (error: unknown) => ({ ...said(error), changed: error instanceof TRPCClientError && (error.data as { code?: string } | undefined)?.code === "changed" }),
      ),
  };
}

/** The editor's unsaved draft, across the forms it mounts, and which of them is the one shown (the last mounted). */
function draftStore() {
  let draft: Carried | null = null;
  let shownForm: string | null = null;
  return {
    take: () => draft,
    put: (next: Carried | null) => {
      draft = next;
    },
    /** A form mounted (its effect: run twice in Strict Mode, to the same effect). */
    show: (form: string) => {
      shownForm = form;
    },
    shown: (form: string) => form === shownForm,
  };
}
type Drafts = ReturnType<typeof draftStore>;

/** A version's save (its form: title, text, `version`, and `intent` "publish" for an article's Publish), and its Keep up to date. */
export type VersionActions = {
  save: (state: FormState, formData: FormData) => Promise<FormState & { version?: string }>;
  keep: (on: boolean, version: string) => Promise<FormState & { version?: string; changed?: boolean }>;
};

export function ChangelogVersionForm({
  projectSlug,
  save,
  keep,
  kind = "changelog",
  defaultName,
  view,
  mediaUrls,
  languages,
  drafts,
  behind,
  wide = false,
}: VersionActions & {
  projectSlug: string;
  kind?: VersionKind;
  defaultName: string;
  view: VersionView;
  mediaUrls: MediaUrls | null;
  /** The sidebar's Languages (none: no list). */
  languages: EntryLanguage[];
  /** The editor's unsaved draft, carried across the forms it mounts (ChangelogVersionEditor). */
  drafts: Drafts;
  /** An article version's sections behind (docs/plan.md L11): how many, Show changes' content, and Update those sections. */
  behind?: Behind;
  /** An article's: its text column as wide as the article's (two headings or more: editorColumn). */
  wide?: boolean;
  /** An article's: Manage languages… in its language picker (owners and admins). */
  manageLanguages?: boolean;
}) {
  // A draft carried from the form before this one (typed after its last save was sent, the page having read again since):
  // this form starts from it, and from the token that typing goes from, so its Save is checked against that.
  const [start] = useState(drafts.take);
  // This form's mount: only the one shown writes the carried draft (a late answer to an unmounted form's save leaves it). Its
  // id stable across renders (Strict Mode calls state initializers twice: a counter there would skip past it).
  const mount = useId();
  useEffect(() => drafts.show(mount), [drafts, mount]);
  const current = () => drafts.shown(mount);
  // The token its text was loaded with, kept as the page reads it again (Keep up to date flipped, say), for Save only: a save
  // made from this text is refused once the version, its marks or the entry's text changed since (changelog.saveTranslation).
  // The switch goes from the page's latest read, as it changes nothing typed here.
  const [loaded, setLoaded] = useState(start?.token ?? view.version);
  // Typed and not saved yet (the title, or any edit in the text: Enter, paste and drop fire no input event there): a refused
  // toggle doesn't read the page again over it. A ref, read when the toggle's answer comes (typing goes on meanwhile), and
  // state, for the page's new reads below.
  const dirty = useRef(!!start);
  const [edited, setEdited] = useState(!!start);
  // Edits so far: a save clears the marks only where none came after it was sent (typing goes on while it saves).
  const edits = useRef(start ? 1 : 0);
  const titleField = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const editor = useRef<Editor | null>(null);
  // The title field grows with its lines (`field-sizing`); where a browser lacks that (Firefox), by its scroll height, as
  // the default language's title does: on mount, on resize, and from its onChange once pasted line breaks are joined.
  const fitTitle = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    const field = titleField.current;
    if (!field || CSS.supports("field-sizing", "content")) {
      return;
    }
    const fit = () => {
      field.style.height = "auto";
      field.style.height = `${field.scrollHeight}px`;
    };
    fitTitle.current = fit;
    fit();
    window.addEventListener("resize", fit);
    return () => {
      fitTitle.current = undefined;
      window.removeEventListener("resize", fit);
    };
  }, []);
  // The addresses of media added in this form (and carried in): the page's next read has only its own text's, so the draft
  // carries them, with this read's own (`mediaUrls`: an image in it the next read drops is still in the draft).
  const added = useRef<MediaUrls>(start?.mediaUrls ?? {});
  const markEdited = () => {
    dirty.current = true;
    edits.current += 1;
    setEdited(true);
    // Carried to the form the page's next read mounts, should it come before this is saved.
    if (current()) {
      drafts.put({ title: titleField.current?.value ?? "", content: (editor.current?.getJSON() as Doc | undefined) ?? view.content, token: loaded, mediaUrls: { ...mediaUrls, ...added.current } });
    }
  };
  // The page read again with a new token but the same text (the form is remounted when its text changes: page.tsx keys it by
  // it): a form with nothing typed goes from that read; one with edits keeps its own, so their save is refused rather than
  // marked up to date with a change they never saw.
  const [seen, setSeen] = useState(view.version);
  if (seen !== view.version) {
    setSeen(view.version);
    if (!edited) {
      setLoaded(view.version);
    }
  }
  const [state, action, pending] = useActionState<FormState, FormData>(async (prev, formData) => {
    const sent = edits.current;
    const result = await save(prev, formData);
    if (!result.error) {
      toast.success(formData.get("intent") === "publish" ? "Published" : "Saved");
      // An answer for a form the page has since replaced: the one now shown goes from its own read (or its carried draft).
      if (!current()) {
        return result;
      }
      // Its own save is what the next one goes from, unless a newer read was taken meanwhile (its token, not this answer's).
      // A Publish that took new translations (`take`) replaced what was sent: then it goes on from there with the page's
      // refresh (the save's), not before it, so typing between the two doesn't carry the new token against text the page
      // hasn't shown yet. Otherwise at once: the text is what was sent, and typing before the refresh lands carries on.
      const sentToken = String(formData.get("version") ?? "");
      const replaced = formData.get("intent") === "publish" && formData.getAll("take").length > 0;
      (replaced ? inTransition : (update: () => void) => update())(() => {
        setLoaded((now) => (now === sentToken ? result.version! : now));
        if (edits.current === sent) {
          dirty.current = false;
          setEdited(false);
          drafts.put(null);
        } else if (!replaced) {
          // Typed after it was sent: still unsaved, carried on from what it saved (never a later read's token).
          const draft = drafts.take();
          if (draft) drafts.put({ ...draft, token: result.version! });
        }
        // Typed during a Publish that took new translations: the carried draft keeps the token it was typed against, so
        // saving it is refused as changed rather than writing over the translations it took (which the typing never saw).
      });
    }
    return result;
  }, {});
  // The top bar's Save says when it's saving, and waits (ChangelogSaveButton).
  const saving = useContext(ChangelogSavingContext);
  useEffect(() => saving?.setPending(pending), [saving, pending]);
  // Keep up to date's save, until its refresh lands (here: Update those sections waits for it too).
  const [keeping, startKeep] = useTransition();
  // An article's version behind English: in how many sections (the language row's, with Update from English).
  const count = behind?.count ?? 0;
  // On the text alone (the labels, line and errors are the app's English): the default language's while the text shown is
  // its, whatever the state (not written, or a first translation on its way or failing).
  const textLang = view.own ? view.code : languages[0]!.code;
  const onInput = (event: FormEvent<HTMLFormElement>) => {
    if ((event.target as HTMLElement).getAttribute("role") !== "switch") {
      markEdited();
    }
  };
  // An article's line goes in the language row its editor keeps mounted (VERSION_LINE).
  const lineSlot = useEditorSlot(kind === "article" ? VERSION_LINE : undefined);
  const keepUpToDate = (
    <KeepUpToDate
      version={view.version}
      // Only where the form's text goes from the read the toggle acted on: text loaded from an older read keeps its
      // token, so its save is still refused.
      onSaved={(actedOn, next) => setLoaded((current) => (current === actedOn ? next : current))}
      dirty={dirty}
      keep={keep}
      pending={keeping}
      start={startKeep}
      kind={kind}
      defaultName={defaultName}
      on={view.keepUpToDate}
      // The team has text in it: its own (written, or an article's draft saved and not published, still "unwritten";
      // with Keep up to date off, text of its own is the team's), which a new translation can replace.
      teamWrote={view.own || view.state === "written" || view.state === "behind" || view.state === "setting"}
      inline={kind === "article"}
    />
  );
  if (kind === "article") {
    // The article editor's frame (article-editor-layout.ts), as the default language's: its toolbar (the text's tools, put
    // there by the editor), the language row (where it stands, Keep up to date, Update from English), the same column.
    // What English changed is under More actions (language-version.tsx).
    const why = articleLine(view, defaultName);
    const sections = count > 0 && view.state !== "waiting";
    const line = (
      <>
        {/* Cut short to fit the row: a tap, a click or the keyboard opens it in full, with what keeping it up to date
            does to the team's published edits (a draft's never give way). */}
        <Popover>
          <PopoverTrigger
            openOnHover
            type="button"
            className="min-w-16 truncate rounded-sm text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            {why}
          </PopoverTrigger>
          <PopoverContent align="start" className="max-w-72 p-3 text-sm">
            {view.state === "current" ? `${why}. Publishing ${defaultName} again replaces your published edits in the sections it touches.` : why}
          </PopoverContent>
        </Popover>
        <span aria-hidden>·</span>
        {keepUpToDate}
        {sections && (
          <>
            <span aria-hidden>·</span>
            <span className="shrink-0 text-highlight-foreground">
              {defaultName} changed in {count} {count === 1 ? "section" : "sections"}
            </span>
            {behind && <BehindActions behind={behind} defaultName={defaultName} dirty={dirty} saving={pending || keeping} />}
          </>
        )}
      </>
    );
    return (
      <form id={VERSION_FORM} {...keepingFields(action)} onInput={onInput} className={editorColumn(wide)}>
        <input type="hidden" name="version" value={loaded} />
        {lineSlot && createPortal(line, lineSlot)}
        <FieldGroup>
          <div className="docs-title-field flex flex-col gap-1">
            <textarea
              ref={titleField}
              name="title"
              aria-label="Title"
              lang={textLang}
              rows={1}
              defaultValue={start?.title ?? view.title}
              // One line, as the default language's title: Enter adds none, a pasted one is joined.
              onKeyDown={(event) => event.key === "Enter" && event.preventDefault()}
              onChange={(event) => {
                if (/[\r\n]/.test(event.currentTarget.value)) event.currentTarget.value = event.currentTarget.value.replace(/[\r\n]+/g, " ");
                fitTitle.current?.();
              }}
              required
              autoComplete="off"
              aria-invalid={state.error ? true : undefined}
              aria-describedby={state.error ? "version-error" : undefined}
              className={cn(BARE_TITLE, EDITOR_TITLE)}
            />
            {state.error && <FieldError id="version-error">{state.error}</FieldError>}
          </div>
          <RichEditor toolbarId="article-toolbar" bare profile="article" name="content" label="Text" lang={textLang} initial={start?.content ?? view.content} editorRef={editor} onChange={markEdited} onMediaUrls={(urls) => (added.current = { ...added.current, ...urls })} uploads={mediaUrls ? { projectSlug, mediaUrls: { ...mediaUrls, ...start?.mediaUrls } } : undefined} />
        </FieldGroup>
      </form>
    );
  }
  // A changelog entry's version: the line over its text, the switch and Languages beside it.
  const line = versionLine(view, defaultName);
  const attention = view.state === "behind" || view.state === "setting" || view.state === "waiting";
  return (
    <form id={VERSION_FORM} {...keepingFields(action)} onInput={onInput} className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start">
      {/* The version read: a save made from it is refused once it's changed (changelog.saveTranslation). */}
      <input type="hidden" name="version" value={loaded} />
      <div className="flex min-w-0 flex-col gap-4">
        {line && (
          <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-3 py-2 text-sm", attention ? "bg-highlight text-highlight-foreground" : "bg-soft")}>
            <p className="mr-auto">{line}</p>
          </div>
        )}
        <div className="flex flex-col gap-2">
          <input
            ref={titleField}
            name="title"
            aria-label="Title"
            lang={textLang}
            defaultValue={start?.title ?? view.title}
            required
            autoComplete="off"
            aria-invalid={state.error ? true : undefined}
            aria-describedby={state.error ? "version-error" : undefined}
            className={`${BARE_TITLE} text-2xl`}
          />
          {state.error && <FieldError id="version-error">{state.error}</FieldError>}
        </div>
        <RichEditor bare profile={kind} name="content" label="What changed" lang={textLang} initial={start?.content ?? view.content} editorRef={editor} onChange={markEdited} onMediaUrls={(urls) => (added.current = { ...added.current, ...urls })} uploads={mediaUrls ? { projectSlug, mediaUrls: { ...mediaUrls, ...start?.mediaUrls } } : undefined} />
      </div>
      <aside aria-label="Version settings" className="flex flex-col gap-6 border-t pt-6 text-sm lg:sticky lg:top-(--app-top) lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6">
        {keepUpToDate}
        {languages.length > 1 && <ChangelogLanguageList languages={languages} current={view.code} />}
      </aside>
    </form>
  );
}

/**
 * Keep up to date: on, it's translated again (and whenever the default language's text changes); over a version the team
 * wrote (`teamWrote`), only once they confirm, as it replaces their text.
 */
function KeepUpToDate({
  keep,
  kind,
  defaultName,
  on,
  teamWrote,
  version,
  onSaved,
  dirty,
  pending,
  start,
  inline = false,
}: {
  keep: VersionActions["keep"];
  kind: VersionKind;
  defaultName: string;
  on: boolean;
  teamWrote: boolean;
  /** The page's latest read of the version (`teamWrote` is that read's too): turning it on over text changed since is refused, not done unconfirmed. */
  version: string;
  /** Done: the read it acted on (`version`) and what the version says now, for the form's next save. */
  onSaved: (actedOn: string, version: string) => void;
  /** The form has edits not saved yet: refused as changed, the page isn't read again over them. */
  dirty: RefObject<boolean>;
  /** Its save, until the page's refresh lands: a transition of the form's (useTransition there). */
  pending: boolean;
  start: TransitionStartFunction;
  /** In the article editor's language row: the switch and its words, no group of its own. */
  inline?: boolean;
}) {
  const [checked, setChecked] = useState(on);
  // What's saved changing (a save turns it off) shows in place: the switch keeps focus, unsaved edits stay.
  const [saved, setSaved] = useState(on);
  if (saved !== on) {
    setSaved(on);
    setChecked(on);
  }
  const [confirming, setConfirming] = useState(false);
  const router = useRouter();
  const save = (next: boolean) => {
    setChecked(next);
    setConfirming(false);
    start(async () => {
      const result = await keep(next, version);
      if (result.changed) {
        setChecked(!next);
        if (dirty.current) {
          // Reading the page again would put its text in place of theirs.
          toast.error("It changed meanwhile. Copy your edits, then reload.");
        } else {
          router.refresh();
          toast.error("It changed meanwhile: shown as it is now. Try again.");
        }
      } else if (result.error) {
        setChecked(!next);
        toast.error(result.error);
      } else {
        // At once, as a plain Save's: the switch replaces no text on screen, so typing before the refresh lands goes
        // from the new version.
        onSaved(version, result.version!);
      }
    });
  };
  const toggle = (
    // Not `disabled` while it saves (focus would leave it): changes are ignored meanwhile.
    <Switch
      checked={checked}
      aria-disabled={pending || undefined}
      className={inline ? "h-4 w-7 before:size-3 checked:before:translate-x-3" : undefined}
      onChange={(event) => {
        if (pending) {
          return;
        }
        const next = event.currentTarget.checked;
        if (next && teamWrote) {
          setConfirming(true);
        } else {
          save(next);
        }
      }}
    />
  );
  return (
    <>
      {inline ? (
        <label className="flex shrink-0 cursor-pointer items-center gap-1.5">
          {toggle}
          Keep up to date
        </label>
      ) : (
        // Under its group label, as the entry editor's sidebar groups are (docs/design.md): no hint sentence.
        <section aria-labelledby="version-translation" className="flex flex-col gap-2">
          <h2 id="version-translation" className="group-label">
            Translation
          </h2>
          <label className="flex items-center justify-between gap-3">
            <span className="font-medium">Keep up to date</span>
            {toggle}
          </label>
        </section>
      )}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Translate it again?</AlertDialogTitle>
            <AlertDialogDescription>
              {/* Published ones: a draft's edits never give way, kept up to date or not. */}
              {kind === "article" ? `Published sections ${defaultName} changed in since your edits take a new translation.` : "A new translation replaces your text in this version."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button onClick={() => save(true)}>Translate again</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** The top bar's Save for a version (its form is below it). */
export const ChangelogVersionSave = () => <ChangelogSaveButton form={VERSION_FORM} primary />;

/** `update`: Update from English (null where nothing translates, no AI set up); `removes`: some of those sections English took out. */
export type Behind = { count: number; update: (() => Promise<FormState>) | null; removes?: boolean };

/** The language row's Update from English: those sections translated again, once confirmed. */
function BehindActions({ behind, defaultName, dirty, saving }: { behind: Behind; defaultName: string; dirty: RefObject<boolean>; saving: boolean }) {
  const [updating, startUpdate] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const update = behind.update;
  if (!update) return null;
  return (
    <>
      <Button
        type="button"
        variant="link"
        size="xs"
        className="h-auto shrink-0 p-0 text-xs text-foreground underline underline-offset-2"
        // Off while the form saves, until its refresh lands: it sends the read the page shows, which the save changed.
        disabled={updating || saving}
        focusableWhenDisabled
        onClick={() => {
          // Updating reads the page again: typing not saved couldn't be saved over it after.
          if (dirty.current) toast.error("Save your edits first.");
          else setConfirming(true);
        }}
      >
        {updating ? "Updating…" : `Update from ${defaultName}`}
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Translate those sections again?</AlertDialogTitle>
            <AlertDialogDescription>
              {/* Some of them English took out: updating takes the team's text there away. */}
              Your edits in them are replaced.{behind.removes && ` Sections ${defaultName} took out are removed.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              onClick={() => {
                setConfirming(false);
                startUpdate(async () => {
                  const result = await update();
                  // Translated in the background: the sections show once it's done (reading the page again).
                  if (result.error) toast.error(result.error);
                  else toast.success("Sections sent for translation");
                });
              }}
            >
              Translate again
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/**
 * An article version's Save draft and Publish in the top bar: both submit its form, Publish saving the draft first. With
 * sections of the draft behind English (`behind`, keys), Publish asks first, for each, to take the new translation (ticked,
 * the default) or keep the edit: ticked ones are sent as `take`; any other section behind stays the team's.
 */
export function ArticleVersionSave({ behind = [], gone = [], defaultName }: { behind?: string[]; gone?: string[]; defaultName: string }) {
  const saving = useContext(ChangelogSavingContext);
  const [asking, setAsking] = useState(false);
  const publish = (
    <Button
      type="submit"
      form={VERSION_FORM}
      name="intent"
      value="publish"
      disabled={saving?.pending}
      focusableWhenDisabled
      // In the dialog: closed once the form is sent, its choices read with it (the submit follows the click).
      onClick={asking ? () => setTimeout(() => setAsking(false)) : undefined}
    >
      Publish
    </Button>
  );
  return (
    <>
      <ChangelogSaveButton form={VERSION_FORM} isNew primary={false} />
      {behind.length === 0 ? (
        publish
      ) : (
        <>
          <Button type="button" disabled={saving?.pending} focusableWhenDisabled onClick={() => setAsking(true)}>
            Publish
          </Button>
          <AlertDialog open={asking} onOpenChange={setAsking}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {defaultName} changed in {behind.length} {behind.length === 1 ? "section" : "sections"}
                </AlertDialogTitle>
                <AlertDialogDescription>Ticked sections take the new translation. Unticked ones keep your edit.</AlertDialogDescription>
              </AlertDialogHeader>
              {/* A long list scrolls inside the dialog (as the command menu's results do), its buttons staying in view. */}
              <fieldset className="flex max-h-[min(24rem,50dvh)] flex-col gap-2 overflow-y-auto">
                <legend className="sr-only">Sections to translate again</legend>
                {behind.map((key) => (
                  <label key={key} className="flex items-start gap-2 text-sm">
                    {/* In the version's form (`form`), though the dialog is outside it. One English took out is unticked:
                        taking it removes the team's text there. */}
                    <input type="checkbox" form={VERSION_FORM} name="take" value={key} defaultChecked={!gone.includes(key)} className="mt-0.5 size-4 shrink-0 accent-primary" />
                    <span>
                      {sectionName(key)}
                      {gone.includes(key) && <span className="block text-muted-foreground">Taken out of {defaultName}: ticking removes it.</span>}
                    </span>
                  </label>
                ))}
              </fieldset>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                {publish}
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>
      )}
    </>
  );
}
