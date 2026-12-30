"use client";

import type { Editor } from "@tiptap/react";
import { type Doc, type MediaUrls } from "@tuti/content";
import type { ChangelogTag, PostStatus } from "@tuti/db";
import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cn } from "cn";
import { CalendarIcon, CheckIcon, ChevronDownIcon, ImageIcon, LoaderCircleIcon, MailIcon, PlusIcon, SparklesIcon, UploadIcon, XIcon } from "lucide-react";
import { TRPCClientError } from "@trpc/client";
import Link from "@/components/link";

import { UpgradeDialog } from "@/components/upgrade-dialog";
import type { UpgradePrompt } from "@/lib/upgrade-prompt";
import {
  createContext,
  type ReactNode,
  useActionState,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  startTransition as commit,
  useTransition,
} from "react";
import { flushSync } from "react-dom";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { keepingFields } from "@/lib/forms";
import { lateFocus } from "@/lib/late-focus";
import { useImageUpload } from "@/components/branding-settings";
import { TAG_LABELS } from "@/components/changelog-tag";
import { useCustomizeForm, useFieldChanged } from "@/components/customize-shell";
import { ImageGenerator, type PickedImage } from "@/components/image-generator";
import { type PickablePost, PostPicker, usePostSearch } from "@/components/post-picker";
import { PostStatusBadge } from "@/components/post-status-badge";
import { PullRequestChip } from "@/components/pull-request-chip";
import { ScreenshotLines } from "@/components/screenshot-lines";
import { IconTooltip } from "@/components/icon-tooltip";
import { BARE_TITLE, RichEditor } from "@/components/rich-editor";
import { SettingBlock, SettingRow, SettingsCard } from "@/components/settings-card";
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
import { Calendar } from "@/components/ui/calendar";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Segmented } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { plural } from "@/lib/autopilot-words";
import { untickedByDefault } from "@/lib/added-pull-requests";
import { MAX_DRAFT_INSTRUCTIONS } from "@/lib/changelog-draft";
import { formatDate, shortDate } from "@/lib/format";
import { MAX_IMAGE_REFERENCES } from "@/lib/image-limits";
import { credits } from "@/lib/usage-format";
import { errorMessage, InOrderProvider, useInOrder, useTRPCClient } from "@/components/trpc";
import type { getChangelogAddChanges } from "@/server/operations/changelog-editor";
import type { OutputOf } from "@/server/operations/define";
import type { CoverDesign } from "@/server/cover-card";
import type { LineScreenshots } from "@/server/operations/screenshots";
import type { FormState } from "@/server/form-state";

export type TagName = Lowercase<ChangelogTag>;

type Entry = {
  number: number;
  title: string;
  content: Doc;
  tags: TagName[];
  /** The keys of the reader groups it's for; none: everyone. */
  groups: string[];
  /** Email-only: emailed to subscribers, listed nowhere. */
  emailOnly?: boolean;
  /** On a private portal: its count is of its readers (who may read it) only. */
  privatePortal?: boolean;
  posts: number[];
  published: boolean;
  /** Its cover (the featured image): a link to its thumbnail size. */
  cover: { id: string; url: string } | null;
  /** The cover at the text column's width (the editor shows it there as readers see it); null without one. */
  wideCoverUrl?: string | null;
  /** Published: how many people it told, those who asked (its posts' shipped emails) and other subscribers (entryTold); null if that isn't known. */
  told: { asked: number; subscribers: number } | null;
  /** Published as new (the widget's and the portal's dot), or quietly. */
  announced: boolean;
  /** Emailed to subscribers already (the first time it was published with Email announcement): never again. */
  emailedSubscribers: boolean;
  /** Of those, how many haven't had it yet (held, or unpublished before they all went): publishing sends theirs. */
  subscribersLeft: number;
  /** How many it was emailed to (sent). */
  subscribersSent: number;
  /** Emailed from the tool it was imported from (Featurebase), not by Tuti: who it went to isn't known here. */
  emailedFrom?: string | null;
  /** Sample content (server/sample-content.ts): it completes sample posts only. */
  sample?: boolean;
  /** A draft imported though it was published in the other tool: the day publishing dates it (that day there, or one the team picked), not announced in the widget (changelog.publish). */
  importedOn?: string | null;
  /** The project's email is paused (its bounces or complaints): nobody's emailed, and the resume doesn't send it later. */
  emailPaused?: boolean;
  /** What the project needs before it emails its changelog (changelogEmailNeeds), and where to set it up (owners and admins only): nobody's emailed. */
  emailMissing?: { line: string; href: string | null } | null;
  /** Its publish date, YYYY-MM-DD: a published one's, or the day a draft is dated when it's published; none: today's. */
  publishDate?: string | null;
};
type PostOption = PickablePost & { status: PostStatus };

const CHANGELOG_FORM = "changelog-form";
/** AiHelpers' menu button: Draft with AI's dialog gives the keyboard's focus back to it once the text is written. */
/** The header's Ask AI: focus goes back to it from Draft with AI's dialog, opened from its own. */
const ASK_AI_BUTTON = "ask-ai";
/**
 * Draft with AI wrote the text before Ask AI was there to take the keyboard's focus back (it shows once the page has the
 * new text, which may come after the dialog closes), or the new text made the form, and its Ask AI, again: that entry's
 * Ask AI takes it as it appears (lateFocus), if the focus went with the old one.
 */
const askAiFocus = lateFocus();

/** The router's client, as the editor's saves are given it (useEditorSave). */
type TrpcClient = ReturnType<typeof useTRPCClient>;

/** What Add changes… lists (changelog.addChanges). */
type MissingChanges = OutputOf<typeof getChangelogAddChanges>;

/**
 * A save through /api/trpc, as the editor's server actions ran: one at a time, in order, with the page's others (its
 * InOrderProvider, in ChangelogSaving: a save and a publish never overlap), refused in the operation's words. The caller
 * reads the page again (router.refresh) inside the transition that applies what it did (#1307).
 */
function useEditorSave() {
  const client = useTRPCClient();
  const inOrder = useInOrder();
  return useCallback(
    <T,>(save: (trpc: typeof client) => Promise<T>): Promise<{ error?: string; value?: T }> =>
      inOrder(() => save(client)).then(
        (value) => ({ value }),
        // No answer from Tuti (the network dropped): said so, as the server actions' failures were.
        (error: unknown) => ({ error: errorMessage(error, "Couldn't reach Tuti. Try again.") }),
      ),
    [client, inOrder],
  );
}
export const ChangelogSavingContext = createContext<{
  pending: boolean;
  setPending: (pending: boolean) => void;
  /** Publish, Unpublish or Draft with AI is running: Save waits for it, as they wait for a save (one would undo the other). */
  publishing: boolean;
  setPublishing: (publishing: boolean) => void;
  /** The cover is uploading: Save waits (it would keep the one before), and so does Publish (it publishes what's saved). */
  uploading: boolean;
  setUploading: (uploading: boolean) => void;
  /** How publishing announces it, picked in the sidebar's Published in (WhoSeesIt): the email announcement, the widget popup. */
  announce: Announce;
  setAnnounce: (announce: Announce) => void;
  /** Draft with AI's dialog is open: from the top bar's button, Publish's dialog or Ask AI's dialog (on the whole text). */
  drafting: boolean;
  setDrafting: (drafting: boolean) => void;
  /** The text has something this release's editor can't show (RichEditor's onUnreadable): AI must not rewrite it either. */
  locked: boolean;
  setLocked: (locked: boolean) => void;
  /** The form's featured image isn't the saved one (one uploaded or removed, not saved yet): Publish offers no cover of its own over it. */
  coverChanged: boolean;
  setCoverChanged: (changed: boolean) => void;
  /** Who sees it or the changelog list changed and isn't saved: Publish waits (it publishes what's saved, to whoever that's for). */
  groupsChanged: boolean;
  setGroupsChanged: (changed: boolean) => void;
  /** A publish date picked and not saved: Publish waits (it dates the entry by what's saved). */
  dateChanged: boolean;
  setDateChanged: (changed: boolean) => void;
  /** Who sees it is Some groups with none ticked: neither Save nor Publish goes until one is, or it's Everyone. */
  noGroupPicked: boolean;
  setNoGroupPicked: (none: boolean) => void;
  /** The form's text, tags or posts changed and aren't saved: Send test email waits (it sends what's saved). */
  textChanged: boolean;
  setTextChanged: (changed: boolean) => void;
} | null>(null);
type Announce = { email: boolean; markNew: boolean };

/** An entry's page: what ChangelogSaveButton (in the top bar) needs from its ChangelogForm (below it). */
export function ChangelogSaving({ children, emailByDefault = true }: { children: ReactNode; emailByDefault?: boolean }) {
  const [pending, setPending] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [uploading, setUploading] = useState(false);
  // An entry imported as a draft starts with Email off: the tool it came from may have emailed it already without saying
  // so (only Featurebase tells), and a second copy of old news can't be taken back. The team can switch it on.
  const [announce, setAnnounce] = useState<Announce>({ email: emailByDefault, markNew: true });
  const [drafting, setDrafting] = useState(false);
  const [locked, setLocked] = useState(false);
  const [coverChanged, setCoverChanged] = useState(false);
  const [groupsChanged, setGroupsChanged] = useState(false);
  const [dateChanged, setDateChanged] = useState(false);
  const [noGroupPicked, setNoGroupPicked] = useState(false);
  const [textChanged, setTextChanged] = useState(false);
  return (
    <ChangelogSavingContext
      value={{ pending, setPending, publishing, setPublishing, uploading, setUploading, announce, setAnnounce, drafting, setDrafting, locked, setLocked, coverChanged, setCoverChanged, groupsChanged, setGroupsChanged, dateChanged, setDateChanged, noGroupPicked, setNoGroupPicked, textChanged, setTextChanged }}
    >
      {/* The page's one queue: the form's save, the top bar's actions and the sidebar's land in the order they're asked for. */}
      <InOrderProvider>{children}</InOrderProvider>
    </ChangelogSavingContext>
  );
}

/**
 * The entry's Save in the top bar (at the bottom of the screen on phones, PageActions' `pinned`): it submits
 * the ChangelogForm below. A new entry's "Save draft" is the page's main action; a saved one's Save sits beside Publish.
 */
export function ChangelogSaveButton({ isNew = false, form = CHANGELOG_FORM, primary = isNew }: { isNew?: boolean; form?: string; primary?: boolean }) {
  const saving = useContext(ChangelogSavingContext);
  const pending = saving?.pending ?? false;
  return (
    // Focusable while disabled: a keyboard user who pressed it keeps their place while it saves.
    <Button type="submit" form={form} variant={primary ? "default" : "outline"} disabled={pending || saving?.publishing || saving?.uploading} focusableWhenDisabled>
      {pending ? "Saving…" : isNew ? "Save draft" : "Save"}
    </Button>
  );
}

/**
 * The entry's featured image (its `cover`), at the text column's width as readers see it: without one, a band to add
 * one (picked or dropped on it); with one, Replace and Remove over it (shown on hover and focus, always on touch screens).
 */
export function FeaturedImage({
  projectSlug,
  entry,
  covers,
  generator,
  onBusy,
  onChange,
}: {
  projectSlug: string;
  entry: Entry | null;
  /** The cover designs "Make a cover" offers a saved entry; null for a new one. */
  covers?: CoverChoices | null;
  /** "Generate" (AI images) for a saved entry; null where the server can't make images. */
  generator?: ImageGeneratorProps | null;
  onBusy: (delta: number) => void;
  /** Removed, or replaced by a generated image. */
  onChange: () => void;
}) {
  const id = useId();
  const add = useRef<HTMLButtonElement>(null);
  const savedCover = entry?.cover ? { id: entry.cover.id, url: entry.wideCoverUrl ?? entry.cover.url } : null;
  const { image, setImage, uploading, error, dragging, drop, inputs, pick } = useImageUpload({
    projectSlug,
    name: "cover",
    id,
    label: "Featured image",
    image: savedCover,
    onBusy,
  });
  // A cover saved from outside the form (composed in the Publish dialog, or set by a teammate) is the form's cover
  // from then on, so the next Save keeps it rather than taking it off: unless the form's own was changed and not saved
  // yet (an upload, a removal), which stays. "Use this cover" is asked for here, so its cover is taken either way.
  const [savedWas, setSavedWas] = useState(savedCover?.id);
  const [made, setMade] = useState(false);
  if (savedWas !== savedCover?.id) {
    setSavedWas(savedCover?.id);
    setMade(false);
    if (made || image?.id === savedWas) {
      setImage(savedCover);
    }
  }
  // Told to Publish, which adds no cover of its own over one that's waiting to be saved.
  const saving = useContext(ChangelogSavingContext);
  const changed = image?.id !== savedCover?.id;
  useEffect(() => saving?.setCoverChanged(changed), [saving, changed]);
  // One dialog, whichever of its two buttons opened it (Add's row or the image's), so it's still there when the cover it
  // made takes the first one's place; then the keyboard's focus goes to Replace, as after an upload.
  const [making, setMaking] = useState(false);
  const focusReplace = useRef(false);
  useEffect(() => {
    if (image && focusReplace.current) {
      focusReplace.current = false;
      replace.current?.focus({ preventScroll: true });
    }
  }, [image]);
  // Over the cover, grey; in the empty row, outlined as Add is.
  const toolVariant = image ? "secondary" : "outline";
  const make = entry && covers && (
    <Button type="button" variant={toolVariant} size="sm" disabled={uploading} focusableWhenDisabled onClick={() => setMaking(true)}>
      Make a cover
    </Button>
  );
  // Generate: its dialog keeps its tries while the editor is open. A generated image used, focus goes to Replace.
  const [generating, setGenerating] = useState(false);
  const used = useRef(false);
  // Out of credits, why it's off: its description (read with it) and its tooltip (hover and focus); the strip at the top
  // of the page says so for everyone (AiPaused).
  const paused = !!generator?.paused;
  const PAUSED = "This project is out of credits";
  const generateButton = entry && generator && (
    <Button
      type="button"
      variant={toolVariant}
      size="sm"
      disabled={uploading || generator.paused}
      focusableWhenDisabled
      aria-describedby={generator.paused ? `${id}-paused` : undefined}
      onClick={() => setGenerating(true)}
    >
      <SparklesIcon />
      Generate
    </Button>
  );
  const generate = generateButton && (paused ? <IconTooltip label={PAUSED}>{generateButton}</IconTooltip> : generateButton);
  // An upload from Add replaces it with the image: focus, dropped with it, moves to Replace (as Remove's goes to Add).
  // (Only then, and only if focus went with Add: a file dropped with the mouse, or someone who moved on while it
  // uploaded, to the text or by a click anywhere else, keeps theirs.)
  const replace = useRef<HTMLButtonElement>(null);
  const fromAdd = useRef(false);
  useEffect(() => {
    if (image && fromAdd.current && (!document.activeElement || document.activeElement === document.body)) {
      // Where they are on the page stays (scrolled away while it uploaded).
      replace.current?.focus({ preventScroll: true });
    }
  }, [image]);
  // After the effect above, which reads it (an upload's image and its end land together); a failed one's is forgotten.
  useEffect(() => {
    fromAdd.current = uploading && document.activeElement === add.current;
    if (!uploading) {
      return;
    }
    // A click elsewhere can leave focus on the page itself, as Add going does: it's moving on all the same. Only a press
    // that takes focus from Add counts (checked once the press has moved it; a touch starting a scroll doesn't).
    let timer: ReturnType<typeof setTimeout> | undefined;
    const movedOn = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (add.current && document.activeElement !== add.current) {
          fromAdd.current = false;
        }
      });
    };
    document.addEventListener("pointerdown", movedOn, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", movedOn, true);
    };
  }, [uploading]);
  const status = uploading && (
    <p role="status" className="text-sm text-muted-foreground">
      Uploading…
    </p>
  );

  return (
    <div role="group" aria-label="Featured image" className="flex flex-col gap-2">
      {image ? (
        <div {...drop} className={cn("group/cover relative", dragging && "rounded-lg ring-2 ring-primary")}>
          {/* Alt text the title, as on the portal. */}
          {/* eslint-disable-next-line @next/next/no-img-element -- from media storage, already resized */}
          <img src={image.url} alt={entry?.title ?? ""} className={cn("h-auto w-full rounded-lg border", uploading && "opacity-50")} />
          {status && <div className="absolute inset-0 flex items-center justify-center">{status}</div>}
          {/* Wraps on a narrow cover (a phone's) rather than running past its left edge. */}
          <div className="absolute top-2 right-2 flex max-w-[calc(100%-1rem)] flex-wrap justify-end gap-2 opacity-0 transition-opacity group-hover/cover:opacity-100 group-focus-within/cover:opacity-100 max-sm:opacity-100 pointer-coarse:opacity-100">
            <Button type="button" variant="secondary" size="sm" aria-label="Replace featured image" ref={replace} disabled={uploading} focusableWhenDisabled onClick={pick}>
              Replace
            </Button>
            {make}
            {generate}
            {paused && generate && (
              <span id={`${id}-paused`} className="sr-only">
                {PAUSED}
              </span>
            )}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              aria-label="Remove featured image"
              // Off while one uploads (its image would come back after), focusable all the same.
              disabled={uploading}
              focusableWhenDisabled
              onClick={() => {
                // Remove goes with the image: focus moves to Add, not out of the form.
                flushSync(() => setImage(null));
                add.current?.focus();
                onChange();
              }}
            >
              Remove
            </Button>
          </div>
        </div>
      ) : (
        // One row, not a tall empty band pushing the text down: the cover takes its room once there is one.
        <div
          {...drop}
          className={cn(
            "flex flex-wrap items-center gap-2 rounded-lg border border-dashed bg-muted/50 p-2.5 transition-colors",
            dragging && "border-primary bg-soft",
          )}
        >
          {/* Dropping one here works too. */}
          <Button type="button" variant="outline" size="sm" ref={add} disabled={uploading} focusableWhenDisabled title="1200×630 works best" aria-describedby={`${id}-cover-size`} onClick={pick}>
            <ImageIcon />
            Add featured image
          </Button>
          <span id={`${id}-cover-size`} className="sr-only">
            1200×630 works best
          </span>
          {make}
          {generate}
          {status}
          {paused && generate && (
            <span id={`${id}-paused`} className="sr-only">
              {PAUSED}
            </span>
          )}
        </div>
      )}
      {inputs}
      {error && <FieldError>{error}</FieldError>}
      {entry && generator && (
        <ImageGenerator
          projectSlug={projectSlug}
          open={generating}
          onOpenChange={setGenerating}
          subtitle={`Cover for “${entry.title}”`}
          defaultSize={{ label: "Cover", width: 1200, height: 630 }}
          // The form's cover (saved or not), then the text's images.
          fromHere={{ label: "From this entry", images: [...(image ? [image] : []), ...generator.bodyImages.filter((each) => each.id !== image?.id)] }}
          logo={generator.logo}
          credits={generator.credits}
          useLabel="Use as cover"
          onUse={(made) => {
            // As a finished upload: the form's cover, kept by Save.
            setImage({ id: made.id, url: made.url });
            used.current = true;
            setGenerating(false);
            onChange();
          }}
          finalFocus={() => {
            if (used.current) {
              used.current = false;
              return replace.current;
            }
            return true;
          }}
        />
      )}
      {entry && covers && (
        <MakeCover
          projectSlug={projectSlug}
          number={entry.number}
          title={entry.title}
          covers={covers}
          // Readers' image, or the one the form shows and hasn't saved: either way, one is replaced.
          replacing={savedCover !== null || image !== null}
          published={entry.published}
          open={making}
          onOpenChange={setMaking}
          // Marked as asked for before it's made: the page refreshed with it can land before the action's answer does.
          onAsking={setMade}
          onMade={() => {
            focusReplace.current = true;
          }}
        />
      )}
    </div>
  );
}

/** The cover designs with something to show for an entry as it's saved, the one picked when nobody picks, and `version`, which changes with each save (its previews are drawn again). */
/** What FeaturedImage's Generate needs: credits are on, the project is out of them, its logo and the entry's images to work from. */
export type ImageGeneratorProps = { credits: boolean; paused: boolean; logo: PickedImage | null; bodyImages: PickedImage[] };

export type CoverChoices = { designs: CoverDesign[]; automatic: CoverDesign; version: number };

const COVER_DESIGN_NAMES: Record<CoverDesign, string> = { title: "Title", screenshot: "Screenshot", sections: "Sections", pattern: "Pattern", background: "Your background" };

/** A cover design to pick (the Publish dialog's, Make a cover's, Settings'): its picture, then its name. */
const coverOption = "relative flex cursor-pointer flex-col gap-1 text-xs text-muted-foreground has-checked:text-foreground";
const coverPicture = "aspect-[1600/840] w-full rounded-md border bg-muted peer-checked:ring-2 peer-checked:ring-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ring";

/** What the Publish dialog's Generate asks the AI for, with the project's logo and the entry's images to work from. */
const coverPrompt = (title: string) =>
  `A cover image for a product update announcing "${title}": a clean, modern illustration of the feature, in the brand's colours. No text, words or letters.`;

/** The Publish dialog's Generate tile: the image made with AI (images.generate), one being made, or AI out of credits. */
type CoverGenerate = { image: PickedImage | null; running: boolean; paused: boolean; onGenerate: () => void };

const OUT_OF_CREDITS = "This project is out of credits";

/**
 * The cover designs to pick from, each a picture of this entry's own cover in it (the team's preview route: the saved
 * title or `headline`, tag, headings and image, with the portal's branding), Generate with `generate`, and "No cover" with `none`.
 */
function CoverDesigns({
  projectSlug,
  number,
  covers,
  value,
  onChange,
  headline = "",
  none = false,
  generate,
  className = "grid-cols-2",
}: {
  projectSlug: string;
  number: number;
  covers: CoverChoices;
  value: CoverDesign | "none" | "generate";
  onChange: (value: CoverDesign | "none" | "generate") => void;
  headline?: string;
  none?: boolean;
  generate?: CoverGenerate;
  /** Its columns. */
  className?: string;
}) {
  const name = useId();
  const query = new URLSearchParams({ v: String(covers.version), ...(headline.trim() && { headline: headline.trim() }) });
  // `relative` (coverOption): each radio (out of sight) stays within its own option, so focus and a click on it land there.
  const option = coverOption;
  const picture = coverPicture;
  // The image in takes the place of Generate's button: if that had the keyboard's focus (gone with it), the image's radio takes it.
  const generated = useRef<HTMLInputElement>(null);
  const buttonFocused = useRef(false);
  // Read as the button goes, before it leaves the page (a ref's cleanup): whether it had the focus then.
  const readFocus = useCallback((picture: HTMLSpanElement | null) => () => {
    buttonFocused.current = !!picture && !!document.activeElement?.contains(picture);
  }, []);
  const shown = generate?.image && !generate.running ? generate.image.id : null;
  useEffect(() => {
    if (shown && buttonFocused.current) {
      buttonFocused.current = false;
      generated.current?.focus({ preventScroll: true });
    }
  }, [shown]);
  // What the status line says: Generating… while one's made, then "Cover generated" only if a new image came (a failed
  // one says nothing here: its toast says why).
  const [said, setSaid] = useState({ text: "", running: false, image: generate?.image?.id });
  if (generate && (generate.running !== said.running || generate.image?.id !== said.image)) {
    setSaid({
      text: generate.running ? "Generating…" : generate.image?.id !== said.image ? "Cover generated" : said.text === "Generating…" ? "" : said.text,
      running: generate.running,
      image: generate.image?.id,
    });
  }
  const generateName = (
    <span className="flex items-center gap-1">
      <SparklesIcon aria-hidden className="size-3 text-primary" />
      Generate
    </span>
  );
  const generateButton = generate && (
    <ButtonPrimitive
      className={cn(option, "w-full text-left")}
      disabled={generate.running || generate.paused}
      focusableWhenDisabled
      aria-describedby={generate.paused ? `${name}-paused` : undefined}
      onClick={generate.onGenerate}
    >
      <span
        ref={readFocus}
        className={cn(
          picture,
          "flex flex-col items-center justify-center gap-1 border-dashed bg-muted/40 text-primary",
          value === "generate" && "ring-2 ring-primary",
          generate.paused && "text-muted-foreground",
        )}
      >
        {generate.running ? (
          <>
            <LoaderCircleIcon aria-hidden className="size-4 animate-spin text-muted-foreground" />
            {/* Said by the status line beside the button (read out: a status inside a button isn't). */}
            <span aria-hidden className="text-xs text-muted-foreground">
              Generating…
            </span>
          </>
        ) : (
          <SparklesIcon aria-hidden className="size-4" />
        )}
      </span>
      {generateName}
    </ButtonPrimitive>
  );
  // Out of credits, it says why on hover and focus too, as Generate does.
  const tryAgain = generate?.image && (
    <ButtonPrimitive
      className="rounded-sm text-xs text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring data-disabled:text-muted-foreground data-disabled:hover:no-underline"
      disabled={generate.running || generate.paused}
      focusableWhenDisabled
      aria-describedby={generate.paused ? `${name}-paused` : undefined}
      onClick={generate.onGenerate}
    >
      Try again
    </ButtonPrimitive>
  );
  return (
    <fieldset className={cn("grid gap-3", className)}>
      <legend className="mb-2 text-sm font-medium">Cover</legend>
      {covers.designs.map((design) => (
        <label key={design} className={option}>
          <input type="radio" name={name} className="peer sr-only" checked={value === design} onChange={() => onChange(design)} />
          {/* eslint-disable-next-line @next/next/no-img-element -- drawn for this entry by the team's preview route */}
          <img src={`/app/${projectSlug}/changelog/${number}/cover/${design}?${query}`} alt="" width={800} height={420} className={picture} />
          {COVER_DESIGN_NAMES[design]}
        </label>
      ))}
      {/* A button until there's an image (picking it costs credits: arrowing through the radios mustn't), then a design like the others, with Try again under it. */}
      {generate && (
        <div className="flex flex-col items-start gap-1">
          {shown ? (
            <label className={cn(option, "w-full")}>
              <input ref={generated} type="radio" name={name} className="peer sr-only" checked={value === "generate"} onChange={() => onChange("generate")} />
              {/* eslint-disable-next-line @next/next/no-img-element -- the generated upload's lasting link */}
              <img src={generate.image!.url} alt="" width={800} height={420} className={cn(picture, "object-cover")} />
              {generateName}
            </label>
          ) : (
            // Always wrapped, as Try again: a first try refused for credits leaves the focus on it.
            <IconTooltip label={OUT_OF_CREDITS} disabled={!generate.paused}>
              {generateButton!}
            </IconTooltip>
          )}
          {/* Always wrapped: running out of credits while it has the focus (its own retry spent the last) keeps the focus on it. */}
          {generate.image && (
            <IconTooltip label={OUT_OF_CREDITS} disabled={!generate.paused}>
              {tryAgain!}
            </IconTooltip>
          )}
          {generate.paused && (
            <span id={`${name}-paused`} className="sr-only">
              {OUT_OF_CREDITS}
            </span>
          )}
          {/* Always on the page, so each change is read out (Try again keeps the focus where it is). */}
          <span role="status" className="sr-only">
            {said.text}
          </span>
        </div>
      )}
      {none && (
        <label className={option}>
          <input type="radio" name={name} className="peer sr-only" checked={value === "none"} onChange={() => onChange("none")} />
          <span aria-hidden className={cn(picture, "border-dashed bg-transparent")} />
          No cover
        </label>
      )}
    </fieldset>
  );
}

/** The design that's picked: theirs while the entry still offers it (a save can take its image away), else the entry's own. */
const pickedCover = <None extends "none" | "generate" | never>(covers: CoverChoices, picked: CoverDesign | None | undefined) =>
  picked !== undefined && (picked === "none" || picked === "generate" || covers.designs.includes(picked as CoverDesign)) ? picked : covers.automatic;

/**
 * "Make a cover" beside the featured image's buttons: the designs drawn for the saved entry, a headline to show in its
 * title's place, and "Use this cover", which keeps the picked one as the entry's cover (changelog.composeCover). Unsaved
 * text stays as it is: the form's cover follows the saved one (FeaturedImage).
 */
function MakeCover({
  projectSlug,
  number,
  title,
  covers,
  replacing,
  published,
  open,
  onOpenChange: setOpen,
  onAsking,
  onMade,
}: {
  projectSlug: string;
  number: number;
  title: string;
  covers: CoverChoices;
  /** The entry has a saved cover, which this one replaces. */
  replacing: boolean;
  published: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Its cover is being made (true), or couldn't be (false): the form takes the entry's next cover as its own. */
  onAsking: (asking: boolean) => void;
  /** Its cover is the entry's now. */
  onMade: () => void;
}) {
  const [picked, setPicked] = useState<CoverDesign>();
  const [headline, setHeadline] = useState("");
  // The previews follow the headline once typing pauses, not at every letter.
  const [shown, setShown] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setShown(headline), 400);
    return () => clearTimeout(timer);
  }, [headline]);
  const [pending, startTransition] = useTransition();
  const design = pickedCover<never>(covers, picked);
  const save = useEditorSave();
  const router = useRouter();
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* No taller than the screen (a phone's, with its keyboard up for the headline): it scrolls. */}
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Make a cover</DialogTitle>
          {/* Unlike an upload, it doesn't wait for Save: said before it's used, with what readers see. */}
          <DialogDescription>
            Drawn from this entry as it&apos;s saved and your portal&apos;s branding. {replacing ? "It replaces the featured image" : "It becomes the featured image"}{" "}
            as soon as you use it, without Save.{published && " Readers see it right away."}
          </DialogDescription>
        </DialogHeader>
        <CoverDesigns projectSlug={projectSlug} number={number} covers={covers} value={design} onChange={(value) => value !== "none" && value !== "generate" && setPicked(value)} headline={shown} />
        <Field>
          <FieldLabel htmlFor="cover-headline">Headline</FieldLabel>
          <Input id="cover-headline" value={headline} onChange={(event) => setHeadline(event.target.value)} maxLength={90} placeholder={title} autoComplete="off" />
        </Field>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={pending}
            focusableWhenDisabled
            onClick={() =>
              startTransition(async () => {
                onAsking(true);
                // Not made, however it failed (an answer with an error, or none at all): the form's own image stays.
                const result = await save((trpc) => trpc.changelog.composeCover.mutate({ project: projectSlug, number, design, headline: headline || undefined }));
                if (result.error) {
                  onAsking(false);
                  toast.error(result.error);
                } else {
                  // Closed with the page read again, in one commit: never the dialog gone before the entry has its cover.
                  commit(() => {
                    onMade();
                    setOpen(false);
                    router.refresh();
                  });
                  toast.success("Cover added");
                }
              })
            }
          >
            {pending ? "Making it…" : "Use this cover"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Writes a new entry (`entry` null) or edits one: the title, its featured image and the text, and beside them (under them on
 * phones) its tags, the posts it completes and where readers see it.
 */
/** The editor's form as changelog.create and changelog.update take it. */
function entryInput(formData: FormData) {
  return {
    title: String(formData.get("title") ?? ""),
    content: formData.get("content") || undefined,
    body: formData.get("content") ? undefined : "",
    tags: formData.getAll("tags").map(String) as TagName[],
    // Only where the form offers groups (the project has some), so a save never clears ones set by the API otherwise.
    groups: formData.has("groupsEditable") ? formData.getAll("groups").map(String) : undefined,
    // Likewise only once changed (WhoSeesIt), so a save never undoes one set meanwhile.
    emailOnly: formData.has("emailOnlyEditable") ? formData.get("emailOnly") === "1" : undefined,
    // Published entries show their posts read-only, so the form doesn't send them.
    posts: formData.has("postsEditable") ? formData.getAll("posts").map(Number) : undefined,
    // The cover's upload id, empty once removed (no field: uploads aren't set up, so it stays as it is).
    cover: formData.has("cover") ? String(formData.get("cover")) || null : undefined,
    // The saved version the form's text was shown from: a save is refused, not putting their lines back, if screenshots
    // went in since (changelog.takeScreenshots).
    screenshotsSince: String(formData.get("screenshotsSeenAt") ?? "") || undefined,
    // Only once picked (PublishDate): a draft left alone is dated the moment it's published.
    publishDate: String(formData.get("publishDate") ?? "") || undefined,
  };
}

/**
 * When it's dated, a day (UTC, as dates are shown): a draft's is today until someone picks one (then it's dated the
 * moment it's published), a published one's can be changed. Sent with Save once picked; no later day than today.
 */
function PublishDate({ published, saved, onChange }: { published: boolean; saved: string | null; onChange: () => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const id = useId();
  // Told to Publish, which waits for it while a picked day isn't saved (it dates the entry by the saved one).
  const saving = useContext(ChangelogSavingContext);
  const unsaved = picked !== null && picked !== saved;
  useEffect(() => {
    saving?.setDateChanged(unsaved);
    return () => saving?.setDateChanged(false);
  }, [saving, unsaved]);
  const day = new Date(picked ?? saved ?? new Date().toISOString().slice(0, 10));
  return (
    <section aria-labelledby={`${id}-label`} className="flex flex-col gap-2">
      <h2 id={`${id}-label`} className="group-label">
        Publish date
      </h2>
      {picked && <input type="hidden" name="publishDate" value={picked} />}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          id={id}
          aria-labelledby={`${id}-label ${id}`}
          className="flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-input bg-card px-2.5 text-left text-sm transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 data-popup-open:border-ring dark:bg-background"
        >
          <span className="truncate">{published ? `Published on ${shortDate(day, "en")}` : shortDate(day, "en")}</span>
          <CalendarIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </PopoverTrigger>
        <PopoverContent className="p-3">
          <Calendar
            mode="single"
            required
            timeZone="UTC"
            selected={day}
            defaultMonth={day}
            disabled={{ after: new Date() }}
            endMonth={new Date()}
            autoFocus
            onSelect={(date) => {
              setPicked(date.toISOString().slice(0, 10));
              setOpen(false);
              onChange();
            }}
          />
        </PopoverContent>
      </Popover>
    </section>
  );
}

export function ChangelogForm({
  projectSlug,
  entry,
  posts,
  standing,
  mediaUrls,
  covers = null,
  canAskAi = false,
  aiPaused = false,
  imageGenerator = null,
  subscribers = 0,
  pullRequests = null,
  groups = [],
  groupsUpgrade = null,
  screenshots = null,
  canTakeScreenshots = false,
  languages = null,
  fillIns = 0,
  completing = 0,
  completionEmails = 0,
}: {
  /** How many of its saved posts publishing would complete, and how many emails that sends (emailedOnCompletion). */
  completing?: number;
  completionEmails?: number;
  projectSlug: string;
  entry: Entry | null;
  /** How many lines its saved text has left to fill in ("[Check: …]", "[Screenshot: …]"): said under its status, since Publish waits for them. */
  fillIns?: number;
  /** Its languages (a published entry's, with other languages): the sidebar's Languages, after its status. */
  languages?: ReactNode;
  /** Its "[Screenshot: …]" lines and their runs (a saved entry's). */
  screenshots?: LineScreenshots | null;
  /** An owner or admin: they take screenshots (changelog.takeScreenshots). */
  canTakeScreenshots?: boolean;
  /** The project's reader groups, for Who sees it (not shown without any). */
  groups?: { key: string; name: string }[];
  /** The plan has no reader groups: picking one opens the upgrade prompt (unpicking works: changelog.update needs the plan only for groups added). */
  groupsUpgrade?: UpgradePrompt | null;
  /** The cover designs "Make a cover" offers (a saved entry, where uploads are set up). */
  covers?: CoverChoices | null;
  /** Its merged pull requests, in their section; null for none (GitHub isn't connected and it has none). */
  pullRequests?: EntryPullRequestsProps | null;
  /** How many people confirmed they want the changelog by email (Email announcement; on a private portal, its readers). */
  subscribers?: number;
  /** The posts it lists, saved (merged ones left out); "Link post…" searches for others. */
  posts: PostOption[];
  /** Where it stands ("Draft", "Published 25 November"), first in the sidebar, as a post's status is; none for a new one. */
  standing?: ReactNode;
  mediaUrls: MediaUrls | null;
  /** Ask AI on selected text (the server has AI). */
  canAskAi?: boolean;
  /** The project is out of credits: the helpers show, disabled. */
  aiPaused?: boolean;
  /** The featured image's Generate (AI images); null where the server can't make them. */
  imageGenerator?: ImageGeneratorProps | null;
}) {
  const editor = useRef<Editor | null>(null);
  /** The editor's Ask AI on the whole text, for the header's button. */
  const askWhole = useRef<(() => void) | null>(null);
  // Called as Ask AI's button is made, not on every render: a render with the old button (Draft with AI's dialog
  // closing) would use up the focus meant for the one the new text makes.
  const entryNumber = entry?.number;
  const takeAskAiFocus = useCallback((button: HTMLButtonElement | null) => askAiFocus.take(button, entryNumber), [entryNumber]);
  const askPausedId = useId();
  // The title grows with its lines (`field-sizing`); where a browser lacks that (Firefox), by its scroll height, as an
  // article's does: when it's made, on resize, and as it's typed in.
  const fitTitle = useCallback((field: HTMLTextAreaElement | null) => {
    if (!field || CSS.supports("field-sizing", "content")) {
      return;
    }
    const refit = () => fit(field);
    refit();
    window.addEventListener("resize", refit);
    return () => window.removeEventListener("resize", refit);
  }, []);
  // Changes not saved yet: the AI helpers edit the saved text, and accepting would lose them.
  const [dirty, setDirty] = useState(false);
  const [linked, setLinked] = useState(entry?.posts ?? []);
  // What publishing does with its linked posts, as saved (the page counts them as a Completed dialog does): said only for
  // a draft that completes some, and emails only where someone would get one. A sample or imported entry's too: publishing
  // it quietly only skips the popup and the subscribers' email.
  const shipsLine =
    entry && !entry.published && completing > 0
      ? completionEmails > 0
        ? "Publishing completes linked posts and emails their voters."
        : "Publishing completes linked posts."
      : null;
  // Saves so far: Who sees it and Published in start afresh after each (from the saved groups), its picks sent again only once changed.
  const [saves, setSaves] = useState(0);
  // Published or unpublished: its posts are the saved ones again (as publishing used them), not links changed before.
  const [published, setPublished] = useState(entry?.published);
  if (published !== entry?.published) {
    setPublished(entry?.published);
    setLinked(entry?.posts ?? []);
  }
  // The featured image uploading (how many): Save waits, "Uploading…" showing on it.
  const [uploading, setUploading] = useState(0);
  const saving = useContext(ChangelogSavingContext);
  // Told to Send test email, which sends what's saved.
  useEffect(() => {
    saving?.setTextChanged(dirty);
    return () => saving?.setTextChanged(false);
  }, [saving, dirty]);
  const save = useEditorSave();
  const router = useRouter();
  const [state, action, pending] = useActionState<FormState, FormData>(async (_prev, formData) => {
    const input = entryInput(formData);
    const number = entry?.number;
    const result = await save((trpc) => (number === undefined ? trpc.changelog.create.mutate({ project: projectSlug, ...input }) : trpc.changelog.update.mutate({ project: projectSlug, number, ...input })));
    if (result.error) {
      return { error: result.error };
    }
    toast.success("Saved");
    commit(() => {
      if (number === undefined) {
        // A new draft opens on its own page.
        router.push(`/app/${projectSlug}/changelog/${result.value!.number}`);
        return;
      }
      // Saved, with the page read again, in one commit: Who sees it and Published in start afresh from the saved groups.
      setDirty(false);
      setSaves((n) => n + 1);
      router.refresh();
    });
    return {};
  }, {});
  // The top bar's Save (ChangelogSaveButton) says when it's saving too.
  useEffect(() => saving?.setPending(pending), [saving, pending]);
  useEffect(() => saving?.setUploading(uploading > 0), [saving, uploading]);
  const link = (numbers: number[]) => {
    setLinked(numbers);
    setDirty(true);
  };

  return (
    // Typing in the form (dialogs in portals, like the AI helpers' instruction, aren't in it).
    <form
      id={CHANGELOG_FORM}
      {...keepingFields(action)}
      onInput={(event) => event.currentTarget.contains(event.target as Node) && setDirty(true)}
      // One column on phones, no wider than the screen (a long pull request title is cut to its line, not run off it).
      className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]"
    >
      {/* Written as it's published: the title, then the text, no boxes, centred at a reading width (the page's comments too). */}
      <FieldGroup className="mx-auto w-full max-w-[51.25rem] min-w-0">
        <div className="flex flex-col gap-2">
          {/* A line that wraps (a long title stays in sight on a phone), as an article's: Enter adds none, nor does a paste. */}
          <textarea
            name="title"
            aria-label="Title"
            rows={1}
            defaultValue={entry?.title}
            placeholder="What shipped, in a few words"
            required
            autoComplete="off"
            aria-invalid={state.error ? true : undefined}
            aria-describedby={state.error ? "entry-error" : undefined}
            // No line breaks in a title; Enter while an input method composes confirms its text, so it's left alone then.
            onKeyDown={(event) => event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229 && event.preventDefault()}
            ref={fitTitle}
            onInput={(event) => {
              const field = event.currentTarget;
              if (/[\r\n]/.test(field.value)) {
                // The caret stays where it was in the text, line breaks counted as the spaces they become.
                const caret = field.value.slice(0, field.selectionStart).replace(/[\r\n]+/g, " ").length;
                field.value = field.value.replace(/[\r\n]+/g, " ");
                field.setSelectionRange(caret, caret);
              }
              fit(field);
            }}
            className={`${BARE_TITLE} resize-none text-[1.875rem] leading-tight [field-sizing:content]`}
          />
          {state.error && <FieldError id="entry-error">{state.error}</FieldError>}
        </div>
        {/* Under the title, as the portal shows it; only where uploads are set up (mediaUrls). */}
        {mediaUrls && (
          <FeaturedImage
            projectSlug={projectSlug}
            entry={entry}
            covers={covers}
            onBusy={(delta) => {
              setUploading((n) => n + delta);
              setDirty(true);
            }}
            generator={imageGenerator}
            onChange={() => setDirty(true)}
          />
        )}
        <div className="flex flex-col gap-2">
          {canAskAi && !saving?.locked && (
            <div className="flex justify-end">
              {/* Off, it still takes focus and says why: read with it (and its title on hover). */}
              <Button
                id={ASK_AI_BUTTON}
                ref={takeAskAiFocus}
                type="button"
                variant="outline"
                size="sm"
                disabled={aiPaused}
                focusableWhenDisabled
                title={aiPaused ? "This project is out of credits" : undefined}
                aria-describedby={aiPaused ? askPausedId : undefined}
                // Off, it still takes the pointer (the button's styles drop it), so a hover shows its title and a tap says why.
                className="aria-disabled:pointer-events-auto aria-disabled:active:translate-y-0"
                onClickCapture={aiPaused ? () => toast("This project is out of credits") : undefined}
                onClick={() => askWhole.current?.()}
              >
                <SparklesIcon />
                Ask AI
              </Button>
              {aiPaused && (
                <span id={askPausedId} className="sr-only">
                  This project is out of credits
                </span>
              )}
            </div>
          )}
          <RichEditor
            bare
            profile="changelog"
            name="content"
            label="What changed"
            placeholder="What's new, and how to use it"
            initial={entry?.content}
            uploads={mediaUrls ? { projectSlug, mediaUrls } : undefined}
            editorRef={editor}
            imageEditing={imageGenerator && { ...imageGenerator, title: entry?.title }}
            askAi={
              canAskAi
                ? {
                    projectSlug,
                    kind: "changelog",
                    entry: entry?.number,
                    paused: aiPaused,
                    opener: (open) => {
                      askWhole.current = open;
                    },
                    // A draft's Draft with AI is beside it: its own dialog (ChangelogEntryActions') says what it replaces.
                    draft: entry && !entry.published ? () => saving?.setDrafting(true) : null,
                  }
                : null
            }
            onChange={() => setDirty(true)}
            // Its AI helpers (here and Draft with AI in the top bar) would rewrite it without what it can't show; told on
            // every editor made, so text that's readable again (the form remounted with it) unlocks them.
            onReadable={(readable) => saving?.setLocked(!readable)}
          />
        </div>
      </FieldGroup>

      {/* Beside the text with a line on its left, as a post's sidebar is, scrolling with the page (one scrollbar, not one
          inside another), its line as tall as the text and at least the pane (its PaneBody, a size container, less its
          padding), with room under its last rows for the support chat's button; under it on phones, after a line. */}
      <aside aria-label="Entry settings" className="flex flex-col gap-6 border-t pt-6 text-sm lg:min-h-[calc(100cqh-3rem)] lg:border-t-0 lg:border-l lg:pt-0 lg:pb-16 lg:pl-5">
        {standing && (
          <section aria-label="Status" className="flex flex-col gap-2">
            <h2 className="group-label">Status</h2>
            <p className="flex flex-wrap items-center gap-1">{standing}</p>
            {fillIns > 0 && <p className="text-xs text-highlight-foreground">{`${fillIns} ${fillIns === 1 ? "line" : "lines"} to fill in`}</p>}
          </section>
        )}
        {/* Afresh after a save, a publish or unpublish, or a read that brings another saved date: never an unsaved pick as the saved one. */}
        <PublishDate
          key={`${saves}:${entry?.published ?? false}:${entry?.publishDate ?? ""}`}
          published={entry?.published ?? false}
          saved={entry?.publishDate ?? null}
          onChange={() => setDirty(true)}
        />
        {languages}
        {/* When the text shown was saved: a save refuses to put back lines screenshots replaced since (saveChangelogEntry). */}
        {screenshots && <input type="hidden" name="screenshotsSeenAt" value={screenshots.savedAt} />}
        {entry && screenshots && (
          <ScreenshotLines
            projectSlug={projectSlug}
            poll={`/app/${projectSlug}/changelog/${entry.number}/screenshots`}
            take={(shows) =>
              save((trpc) => trpc.changelog.takeScreenshots.mutate({ project: projectSlug, number: entry.number, shots: shows.map((show) => ({ show })) })).then(({ error }) => {
                // Started: the page read again, its lines' runs with it.
                if (!error) {
                  commit(() => router.refresh());
                }
                return { error };
              })
            }
            screenshots={screenshots}
            canTake={canTakeScreenshots}
            dirty={dirty}
          />
        )}
        <fieldset className="flex flex-col gap-2">
          <legend className="group-label mb-2">Tags</legend>
          {/* Chips, all one neutral style (a picked one ticked, a shade darker): each its checkbox, unseen, laid over it. */}
          <div className="flex flex-wrap gap-x-2 gap-y-1.5">
            {(Object.keys(TAG_LABELS) as ChangelogTag[]).map((tag) => (
              <label
                key={tag}
                className="group/tag relative inline-flex h-7 items-center gap-1 rounded-full border px-3 text-[0.8125rem] transition-[background-color,border-color,scale] select-none hover:bg-foreground/4 motion-safe:active:scale-[0.97] has-checked:border-foreground/20 has-checked:bg-foreground/8 has-checked:pl-2.5 has-checked:font-semibold has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
              >
                <input
                  type="checkbox"
                  name="tags"
                  value={tag.toLowerCase()}
                  defaultChecked={entry?.tags.includes(tag.toLowerCase() as TagName)}
                  className="absolute inset-0 cursor-pointer appearance-none rounded-full outline-none"
                />
                <CheckIcon aria-hidden className="hidden size-3.5 group-has-checked/tag:block" />
                {TAG_LABELS[tag]}
              </label>
            ))}
          </div>
        </fieldset>
        <WhoSeesIt
          key={`${saves}:${entry?.groups.join() ?? ""}:${entry?.emailOnly ?? false}`}
          groups={groups}
          picked={entry?.groups ?? []}
          emailOnly={entry?.emailOnly ?? false}
          entry={entry}
          subscribers={subscribers}
          upgrade={groupsUpgrade}
          saving={pending}
          onChange={() => setDirty(true)}
        />
        {/* What it ships: the posts it completes (with what publishing does to them) and the pull requests it's written from. */}
        <div className="flex flex-col gap-2">
          {/* Published: the saved ones, which publishing completed (not links changed since and not saved). */}
          <CompletedPosts
            projectSlug={projectSlug}
            posts={posts}
            linked={entry?.published ? entry.posts : linked}
            editable={!entry?.published}
            sampleEntry={entry?.sample ?? false}
            onChange={link}
          />
          {shipsLine && <p className="text-xs text-muted-foreground">{shipsLine}</p>}
        </div>
        {entry && pullRequests && <EntryPullRequests projectSlug={projectSlug} number={entry.number} published={entry.published} dirty={dirty} pullRequests={pullRequests} />}
      </aside>
    </form>
  );
}

/**
 * Where an entry goes and who it's for, under two group labels. Published in: the changelog list (saved: off is
 * `emailOnly`), the widget popup and the email announcement (picked here for Publish, ChangelogSaving; a published entry's
 * say what happened). Who sees it: Everyone, or Some groups (the reader groups as chips; not shown without any). The groups and
 * the list are sent only once changed, so a save of the text never touches ones set meanwhile (by the API, or a
 * teammate), nor needs the plan for groups it already has.
 */
export function WhoSeesIt({
  groups,
  picked,
  emailOnly = false,
  entry = null,
  subscribers = 0,
  upgrade,
  saving: pending = false,
  onChange,
}: {
  groups: { key: string; name: string }[];
  picked: string[];
  /** Saved as email-only: emailed to subscribers, listed nowhere. */
  emailOnly?: boolean;
  /** The saved entry: the widget popup and the email are for one (a new entry has the list only). */
  entry?: Entry | null;
  /** How many people publishing would email (on a private portal, its readers; for groups, theirs). */
  subscribers?: number;
  upgrade: UpgradePrompt | null;
  /** A save is running: the picks wait for it (one made now would be dropped as the picker starts afresh after it). */
  saving?: boolean;
  onChange: () => void;
}) {
  const [changed, setChanged] = useState(false);
  const [someGroups, setSomeGroups] = useState(picked.length > 0);
  const [listed, setListed] = useState(!emailOnly);
  const [upgrading, setUpgrading] = useState(false);
  // Told to Publish, which waits for it: while this has a change it hasn't saved, and no longer once it's gone
  // (started afresh after a save, or with the form when new saved text replaces it, which drops the picks too).
  const saving = useContext(ChangelogSavingContext);
  const listChanged = listed === emailOnly;
  // Some groups with none ticked (none yet, or the plan refused one) would be saved, and published, for everyone: the
  // form isn't sent (the first chip says why) and Publish waits, until one is ticked or it's Everyone.
  const [ticked, setTicked] = useState(picked);
  const noGroup = someGroups && ticked.length === 0;
  const chips = useRef<HTMLDivElement>(null);
  useEffect(() => chips.current?.querySelector("input")?.setCustomValidity(noGroup ? "Pick a group, or choose Everyone." : ""), [noGroup]);
  const held = changed || listChanged || noGroup;
  useEffect(() => {
    saving?.setGroupsChanged(held);
    saving?.setNoGroupPicked(noGroup);
    return () => {
      saving?.setGroupsChanged(false);
      saving?.setNoGroupPicked(false);
    };
  }, [saving, held, noGroup]);
  const announce = saving?.announce ?? { email: true, markNew: true };
  const pick = (change: Partial<Announce>) => saving?.setAnnounce({ ...announce, ...change });
  const needsId = useId();
  const reachesId = useId();
  // Who it reaches: the list, the widget and the email all leave out anyone outside its groups. Not said once it's been
  // emailed with groups: those it went to keep it.
  const reach = !someGroups ? null : entry?.emailedSubscribers ? null : "Only users in selected groups";
  return (
    <>
      {changed && <input type="hidden" name="groupsEditable" value="1" />}
      {listChanged && <input type="hidden" name="emailOnlyEditable" value="1" />}
      {!listed && <input type="hidden" name="emailOnly" value="1" />}
      {/* Where it goes, then who sees it. */}
      <fieldset className="flex flex-col gap-2">
        <legend className="group-label mb-2">Published in</legend>
        <div className="flex flex-col gap-1">
        <GoesToRow
          label="Changelog list"
          checked={listed}
          // Off, but in the keyboard's reach while a save runs.
          aria-disabled={pending || undefined}
          onChange={() => {
            if (!pending) {
              setListed(!listed);
              onChange();
            }
          }}
        />
        {entry && <AnnounceRows entry={entry} subscribers={subscribers} listed={listed} announce={announce} pick={pick} />}
        </div>
      </fieldset>
      {groups.length > 0 && (
        <fieldset className="flex flex-col gap-2">
          <legend className="group-label mb-2">Who sees it</legend>
          <Segmented
            name="audience"
            aria-label="Who sees it"
            aria-describedby={[upgrade && needsId, reach && reachesId].filter(Boolean).join(" ") || undefined}
            options={[
              { value: "everyone", label: "Everyone" },
              { value: "some", label: "Some groups" },
            ]}
            value={someGroups ? "some" : "everyone"}
            onValueChange={(value) => {
              // While a save runs, nothing changes (as with the chips), but the keyboard keeps its place.
              if (pending) {
                return;
              }
              // Picking groups needs the plan (a project can keep its groups after a downgrade): the prompt opens and it
              // stays on Everyone. One saved for some keeps them, to unpick.
              if (value === "some" && upgrade && picked.length === 0) {
                setUpgrading(true);
                return;
              }
              setSomeGroups(value === "some");
              // Everyone is no groups: the chips hide and aren't sent (unpicking always works, on any plan); back on
              // Some groups, they're as they were.
              if (value === "everyone" && (picked.length > 0 || changed)) {
                setChanged(true);
                onChange();
              }
            }}
          />
          {/* Hidden, not gone: picks not saved yet come back with Some groups. */}
          <div ref={chips} hidden={!someGroups} className="flex flex-wrap gap-2">
            {groups.map((group) => (
              <label
                key={group.key}
                className="group/tag relative inline-flex items-center gap-1 rounded-full border px-3 py-1 text-sm text-muted-foreground transition-colors select-none hover:bg-muted has-checked:border-primary has-checked:text-foreground has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
              >
                <input
                  type="checkbox"
                  name="groups"
                  value={group.key}
                  defaultChecked={picked.includes(group.key)}
                  // Under Everyone, not sent: no groups.
                  disabled={!someGroups}
                  // Off, but in the keyboard's reach: a chip focused as a save starts keeps its focus.
                  aria-disabled={pending || undefined}
                  aria-describedby={[upgrade && needsId, reach && reachesId].filter(Boolean).join(" ") || undefined}
                  onClick={(event) => {
                    if (pending) {
                      event.preventDefault();
                      return;
                    }
                    // Picking one needs the plan: the prompt opens and it stays unpicked.
                    if (upgrade && event.currentTarget.checked && !picked.includes(group.key)) {
                      event.preventDefault();
                      setUpgrading(true);
                    }
                  }}
                  onChange={(event) => {
                    // The pick the prompt refused, or made while a save runs (onClick put it back), isn't a change.
                    if (pending || (upgrade && event.currentTarget.checked && !picked.includes(group.key))) {
                      return;
                    }
                    const on = event.currentTarget.checked;
                    setTicked((keys) => (on ? [...keys, group.key] : keys.filter((key) => key !== group.key)));
                    setChanged(true);
                    onChange();
                  }}
                  className="absolute inset-0 cursor-pointer appearance-none rounded-full outline-none"
                />
                <CheckIcon aria-hidden className="hidden size-3.5 group-has-checked/tag:block" />
                {group.name}
              </label>
            ))}
          </div>
          {reach && (
            <p id={reachesId} className="text-xs text-muted-foreground">
              {reach}
            </p>
          )}
          {upgrade && (
            <>
              <span id={needsId} hidden>
                {upgrade.title}
              </span>
              <UpgradeDialog prompt={upgrade} open={upgrading} onOpenChange={setUpgrading} />
            </>
          )}
        </fieldset>
      )}
    </>
  );
}

/** A row of Published in: its label (the switch's name) and at most one short line under it (its description). */
function GoesToRow({ label, line, ...input }: { label: string; line?: React.ReactNode } & Omit<React.ComponentProps<"input">, "type">) {
  const id = useId();
  return (
    <div className="flex items-center gap-3 py-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <label htmlFor={id}>{label}</label>
        {line && (
          <p id={`${id}-line`} className="text-xs text-muted-foreground">
            {line}
          </p>
        )}
      </div>
      <Switch id={id} aria-describedby={line ? `${id}-line` : undefined} {...input} />
    </div>
  );
}

/**
 * The widget popup and the email announcement: a draft's are picked for Publish (all on to start with, ChangelogSaving);
 * where they can't go (a sample entry, an imported one, one published without email) they're off with the reason, and a
 * published entry's say what happened. An email-only entry is in no widget (publishing never announces it).
 */
function AnnounceRows({
  entry,
  subscribers,
  listed,
  announce,
  pick,
}: {
  entry: Entry;
  subscribers: number;
  /** The changelog list's switch, as it is now (not saved yet, Publish waits). */
  listed: boolean;
  announce: Announce;
  pick: (change: Partial<Announce>) => void;
}) {
  // Not the entry's fields: picking doesn't make it unsaved.
  const quiet = { onInput: (event: React.FormEvent) => event.stopPropagation() };
  const askedLine = entry.told && entry.told.asked > 0 ? `told ${entry.told.asked} ${entry.told.asked === 1 ? "person" : "people"} who asked` : null;
  const join = (...lines: (string | null)[]) => {
    const text = lines.filter(Boolean).join(" · ");
    return text && text[0].toUpperCase() + text.slice(1);
  };
  // An imported entry isn't announced in the widget (old news there), but emailing it is theirs to pick, as any entry's.
  const quietReason = entry.sample ? "Not for sample entries" : entry.importedOn ? "Published before the import" : null;
  const popup = entry.published ? (
    <GoesToRow label="Widget" checked={listed && entry.announced} disabled line={listed ? null : "Needs the changelog list"} readOnly />
  ) : quietReason ? (
    <GoesToRow label="Widget" checked={false} disabled line={quietReason} readOnly />
  ) : (
    <GoesToRow
      label="Widget"
      // Off with the list, and back as it was once the list is on again: the pick is kept.
      checked={listed && announce.markNew}
      disabled={!listed}
      line={listed ? null : "Needs the changelog list"}
      onChange={(event) => pick({ markNew: event.target.checked })}
      {...quiet}
    />
  );
  const sentLine = entry.emailedFrom
    ? `Sent from ${entry.emailedFrom}`
    : entry.subscribersLeft > 0
      ? `${subscriberCountText(entry.subscribersLeft)} still to go`
      : `Sent to ${subscriberCountText(entry.subscribersSent)}`;
  const n = subscribers;
  const countLine = entry.emailPaused
    ? "Your project's email is paused"
    : entry.groups.length > 0
      ? // Counted in its groups only (changelogEmailed sends it to no one else).
        n === 0
        ? "No subscribers in these groups"
        : subscriberCountText(n)
      : entry.privatePortal
        ? n === 0
          ? "No readers subscribed"
          : `${n} ${n === 1 ? "reader" : "readers"} subscribed`
        : n === 0
          ? "No subscribers yet"
          : subscriberCountText(n);
  const email = entry.published ? (
    <GoesToRow label="Email" checked={entry.emailedSubscribers} disabled readOnly line={join(entry.emailedSubscribers ? sentLine : "Not sent", askedLine)} />
  ) : entry.sample ? (
    <GoesToRow label="Email" checked={false} disabled readOnly line="Not for sample entries" />
  ) : !entry.emailedSubscribers && entry.emailMissing ? (
    // Not until the project has its own domain to send from (changelogEmailNeeds): off, with what's missing.
    <GoesToRow
      label="Email"
      checked={false}
      disabled
      readOnly
      line={
        entry.emailMissing.href ? (
          <Link href={entry.emailMissing.href} className="text-primary underline underline-offset-4">
            {entry.emailMissing.line}
          </Link>
        ) : (
          entry.emailMissing.line
        )
      }
    />
  ) : entry.emailedSubscribers ? (
    // Emailed once already: publishing again sends it only to those it's still to go to, whatever's picked.
    <GoesToRow label="Email" checked disabled readOnly line={sentLine} />
  ) : (
    <GoesToRow
      label="Email"
      checked={announce.email && n > 0}
      disabled={n === 0}
      line={countLine}
      onChange={(event) => pick({ email: event.target.checked })}
      {...quiet}
    />
  );
  return (
    <>
      {popup}
      {email}
    </>
  );
}

/** "3 subscribers", "1 subscriber". */
const subscriberCountText = (n: number) => `${n} ${n === 1 ? "subscriber" : "subscribers"}`;

/**
 * What the Publish dialog says happens, in one line: on the portal and in the widget, the posts it completes, and how
 * many emails it sends (said as `count`), split in `who` for the count's popover: to the subscribers (the first time;
 * publishing again, those it's still to go to) and to the people who asked for its posts. Emails, not people: nobody is
 * left out of one for being in the other, and each post it completes sends its own (postShipped).
 */
export function publishSummary({
  email,
  subscribers,
  emailedSubscribers,
  subscribersLeft,
  posts,
  asked,
  emailOnly = false,
}: {
  email: boolean;
  /** Email-only: listed nowhere, so it doesn't go on the portal or in the widget. */
  emailOnly?: boolean;
  subscribers: number;
  emailedSubscribers: boolean;
  subscribersLeft: number;
  /** How many posts it completes. */
  posts: number;
  /** How many emails the posts' Completed sends (emailedOnCompletion, summed over the posts). */
  asked: number;
}): { start: string; count: string | null; who: string } {
  const toSubscribers = emailedSubscribers ? subscribersLeft : email ? subscribers : 0;
  const emails = toSubscribers + asked;
  const where = `${emailOnly ? "It's listed nowhere" : "It goes on your portal and in your widget"}${posts > 0 ? `, completes ${plural(posts, "post")}` : ""}`;
  const who = [
    toSubscribers > 0 && `${toSubscribers} to ${emailedSubscribers ? "subscribers who haven't had it yet" : `your ${toSubscribers === 1 ? "subscriber" : "subscribers"}`}`,
    asked > 0 && `${asked} to the people who asked for ${posts === 1 ? "the post" : "the posts"} it completes`,
  ]
    .filter(Boolean)
    .join(", and ");
  return emails > 0 ? { start: `${where}${posts > 0 ? "" : ","} and sends `, count: plural(emails, "email"), who: `${who}.` } : { start: where, count: null, who: "" };
}

/** A sidebar group's heading row: its label and, at the row's end, its action; then how many it has ("2 posts"), while it has any. */
function GroupHeading({ count, children }: { count: string | null; children: [heading: ReactNode, action: ReactNode] }) {
  return (
    <>
      <div className="flex min-h-7 items-center gap-2">
        {children[0]}
        <span className="ml-auto">{children[1]}</span>
      </div>
      {count && <p className="font-medium tabular-nums">{count}</p>}
    </>
  );
}

/**
 * The posts an entry completes: each opens the post; a draft's are removed or added with "Link post…" (a search
 * of the planned, in-progress and completed posts, findPostsToComplete), saved with the form. A published entry's
 * can't change: publishing completed them.
 */
function CompletedPosts({
  projectSlug,
  posts,
  linked,
  editable,
  sampleEntry,
  onChange,
}: {
  projectSlug: string;
  /** A sample entry: "Link post…" offers sample posts only, a real one real posts only (changelog.update refuses the rest). */
  sampleEntry: boolean;
  /** The ones it lists, saved. */
  posts: PostOption[];
  /** The ones it completes, by number. */
  linked: number[];
  editable: boolean;
  onChange: (linked: number[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const client = useTRPCClient();
  const search = usePostSearch<PostOption>((q) =>
    client.changelog.findPosts.query({ project: projectSlug, q, sample: sampleEntry }).then(
      (found) => found,
      (error: unknown) => ({ error: errorMessage(error) }),
    ),
  );
  // Posts picked from the search, not saved yet.
  const [picked, setPicked] = useState<PostOption[]>([]);
  const linkButton = useRef<HTMLButtonElement>(null);
  const known = [...posts, ...picked];
  const shown = linked.flatMap((number) => known.find((post) => post.number === number) ?? []);

  return (
    <section aria-label="Posts it completes" className="flex flex-col gap-2">
      {editable && <input type="hidden" name="postsEditable" value="1" />}
      {/* The ones shown: a linked post merged away since isn't (saving drops it; it can't be listed). */}
      {editable && shown.map((post) => <input key={post.number} type="hidden" name="posts" value={post.number} />)}
      <GroupHeading count={shown.length > 0 ? plural(shown.length, "post") : null}>
        <h2 className="group-label">Posts it completes</h2>
        {editable && (
          <Dialog
            open={open}
            onOpenChange={(next) => {
              setOpen(next);
              search.restart(next);
            }}
          >
            {/* Its name says what it links. */}
            <DialogTrigger render={<Button ref={linkButton} type="button" variant="ghost" size="xs" aria-label="Link post…" />}>
              <PlusIcon />
              Link
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Link a post</DialogTitle>
                <DialogDescription>Pick a planned, in-progress or completed post this entry ships.</DialogDescription>
              </DialogHeader>
              <PostPicker
                candidates={search.found.filter((post) => !linked.includes(post.number))}
                query={search.query}
                onQueryChange={search.onQueryChange}
                onPick={(post) => {
                  setPicked([...picked, post]);
                  onChange([...linked, post.number]);
                  setOpen(false);
                  search.restart(false);
                }}
                searching={search.searching}
              />
            </DialogContent>
          </Dialog>
        )}
      </GroupHeading>
      {shown.length > 0 && (
        <ul className="flex flex-col gap-2">
          {shown.map((post) => (
            <li key={post.number} className="flex items-start gap-2">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                {/* In a new tab: leaving would lose what isn't saved. */}
                <Link href={`/app/${projectSlug}/p/${post.number}`} target="_blank" className="break-words hover:underline">
                  {post.title}
                </Link>
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  <PostStatusBadge status={post.status} />#{post.number}
                </span>
              </div>
              {editable && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove “${post.title}”`}
                  title="Remove"
                  onClick={() => {
                    // The button goes: focus stays in the list's place, on "Link post…".
                    linkButton.current?.focus();
                    onChange(linked.filter((n) => n !== post.number));
                  }}
                >
                  <XIcon />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export type EntryPullRequestsProps = {
  /** The pull requests it has; `id`, `author` and `mergedAt` where Autopilot read it (PullRequestChip). */
  list: { id?: string; repo: string; number: number; url: string; title: string; author?: string; mergedAt?: string }[];
  /** GitHub is connected: a draft has "Add changes…". */
  canAdd: boolean;
  /** Where adding puts them: null for this entry (the running draft), else the running draft's title (one that would be started). */
  addsTo: string | null;
};

/** A title field's height to its lines, where the browser has no `field-sizing` (Firefox); elsewhere CSS does it. */
function fit(field: HTMLTextAreaElement) {
  if (!CSS.supports("field-sizing", "content")) {
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }
}

/** The section's heading: Take out and Add change its rows (and a new text remounts the form), so focus goes here. */
const PULL_REQUESTS_HEADING = "entry-pull-requests";
const focusPullRequests = { next: false };

/**
 * The merged pull requests an entry has: each opens on GitHub; a draft's are taken out (with their line,
 * changelog.removePullRequest) or added with "Add changes…" (changelog.missingChanges, changelog.addPullRequests), both
 * saved at once, on the saved text. A published entry's are listed as they shipped.
 */
function EntryPullRequests({
  projectSlug,
  number,
  published,
  dirty,
  pullRequests: { list, canAdd, addsTo },
}: {
  projectSlug: string;
  number: number;
  published: boolean;
  /** The form has changes that aren't saved: taking one out or adding edits the saved text, and the form starts afresh with it. */
  dirty: boolean;
  pullRequests: EntryPullRequestsProps;
}) {
  const [pending, startTransition] = useTransition();
  // The first five; all of them once Add or Take out changes the list (ones just added go at the end, past the five).
  const [expanded, setExpanded] = useState(() => focusPullRequests.next);
  // Once the list has changed (or the form, given a new text, is made again with it): focus to the heading, if asked.
  const shown = list.map((pr) => pr.url).join(" ");
  const [had, setHad] = useState(shown);
  if (had !== shown) {
    setHad(shown);
    if (focusPullRequests.next) {
      setExpanded(true);
    }
  }
  useEffect(() => {
    if (focusPullRequests.next) {
      focusPullRequests.next = false;
      document.getElementById(PULL_REQUESTS_HEADING)?.focus();
    }
  }, [shown]);
  const saved = () => {
    if (dirty) {
      toast.error("Save your changes first: pull requests change the saved text.");
    }
    return !dirty;
  };
  // Asked first (docs/design.md): its line leaves the text, with whatever the team wrote in it, and adding it back
  // brings Autopilot's line or its title.
  const [confirming, setConfirming] = useState<{ url: string; ref: string } | null>(null);
  const save = useEditorSave();
  const router = useRouter();
  const takeOut = (url: string) =>
    startTransition(async () => {
      // Its button goes (disabled meanwhile, then gone): focus goes to the section's heading.
      focusPullRequests.next = true;
      const result = await save((trpc) => trpc.changelog.removePullRequest.mutate({ project: projectSlug, number, url }));
      if (result.error) {
        // The dialog stays, to try again or cancel.
        focusPullRequests.next = false;
        toast.error(result.error);
      } else {
        // Closed with the page read again (its line gone from the text), in one commit.
        commit(() => {
          setConfirming(null);
          router.refresh();
        });
        toast.success("Taken out");
      }
    });

  return (
    <section aria-labelledby={PULL_REQUESTS_HEADING} className="flex flex-col gap-2">
      <GroupHeading count={list.length > 0 ? plural(list.length, "merged PR") : null}>
        <h2 id={PULL_REQUESTS_HEADING} tabIndex={-1} className="group-label outline-none">
          Pull requests
        </h2>
        {!published && canAdd && <AddChanges projectSlug={projectSlug} addsTo={addsTo} saved={saved} />}
      </GroupHeading>
      {list.length > 0 && (
        <ul className="flex flex-col gap-1">
          {list.slice(0, expanded ? undefined : 5).map((pr) => (
            <li key={pr.url} className="flex items-center gap-2">
              {/* As Autopilot shows them: "PR #41", its title on one line, and a link to GitHub on hover or a press. */}
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <PullRequestChip projectSlug={projectSlug} pr={pr} />
                {/* The chip's name says it already ("PR #41: <title>"): read once. In full in the chip's popover. */}
                <span aria-hidden title={pr.title} className="min-w-0 truncate">
                  {pr.title}
                </span>
              </div>
              {!published && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Take out ${pr.repo}#${pr.number}`}
                  title="Take out"
                  disabled={pending}
                  focusableWhenDisabled
                  onClick={() => saved() && setConfirming({ url: pr.url, ref: `${pr.repo}#${pr.number}` })}
                >
                  <XIcon />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {/* As Docs' "Waiting to publish": the first five, the rest on a press. */}
      {list.length > 5 && (
        <button type="button" className="flex items-center gap-1.25 self-start text-[13px] text-muted-foreground" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <ChevronDownIcon className="size-4" />
          {expanded ? "Show fewer" : `Show ${list.length - 5} more`}
        </button>
      )}
      {/* Not closed while it's taking it out: Cancel then would undo nothing. */}
      <AlertDialog open={confirming !== null} onOpenChange={(open) => !open && !pending && setConfirming(null)}>
        <AlertDialogContent closeDisabled={pending}>
          <AlertDialogHeader>
            <AlertDialogTitle>Take out {confirming?.ref}?</AlertDialogTitle>
            <AlertDialogDescription>
              Its line leaves the text, with any changes you made to it.
              {/* Only where it can (GitHub connected): Add changes… is the way back. */}
              {canAdd && " Add changes… puts it back with Tuti AI's line or its title."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={pending} focusableWhenDisabled onClick={() => confirming && takeOut(confirming.url)}>
              Take out
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/** "Add changes…": the merged pull requests no entry has, those Autopilot found nothing for users in unticked, added to the running draft. */
function AddChanges({ projectSlug, addsTo, saved }: { projectSlug: string; addsTo: string | null; saved: () => boolean }) {
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<{ error?: string; missing?: MissingChanges } | null>(null);
  const [unticked, setUnticked] = useState<Set<string>>(new Set());
  const [pending, startTransition] = useTransition();
  // Adding (not reading GitHub, which can be left): the dialog stays until it's done, or what's typed meanwhile would be
  // lost when the page reloads with the added lines.
  const [adding, startAdding] = useTransition();
  const client = useTRPCClient();
  const save = useEditorSave();
  const router = useRouter();
  const missing = found?.missing;
  const key = (pr: { repo: string; number: number }) => `${pr.repo}#${pr.number}`;
  const picked = missing?.pullRequests.filter((pr) => !unticked.has(key(pr))) ?? [];
  const since = missing && formatDate(new Date(missing.since));
  const cost = missing?.cost;

  const read = () =>
    startTransition(async () => {
      const result: { error?: string; missing?: MissingChanges } = await client.changelog.addChanges.query({ project: projectSlug }).then(
        (missing) => ({ missing }),
        (error: unknown) => ({ error: errorMessage(error) }),
      );
      setFound(result);
      setUnticked(untickedByDefault(result.missing?.pullRequests ?? []));
    });
  const add = () =>
    // Into this draft's text: what isn't saved would be lost (adding to another draft leaves this one alone).
    (addsTo !== null || saved()) &&
    startAdding(async () => {
      focusPullRequests.next = addsTo === null;
      // In batches into the same running draft (changelog.addPicked): a batch refused after others went in says so, with
      // how many were added (they stay).
      const answer = await save((trpc) => trpc.changelog.addPicked.mutate({ project: projectSlug, pullRequests: picked.map(({ repo, number }) => ({ repo, number })) }));
      const result = { error: answer.error ?? answer.value?.refused, added: answer.value?.added };
      // Nothing added (all in an entry by now, or refused): the list doesn't change, so nothing would clear the flag. Some
      // added (a later batch refused): it does, and focus goes to the section's heading as after a success.
      if (!result.added) {
        focusPullRequests.next = false;
      }
      if (result.error) {
        // In a toast too, which stays: the dialog may have been closed meanwhile, or (some added before a later batch
        // was refused) the page reloads with them, which remounts it closed in the draft they went into.
        toast.error(result.added ? `Added ${plural(result.added, "pull request")}, then: ${result.error}` : result.error);
        commit(() => {
          setFound({ ...found, error: result.error });
          // Read again whatever it said: those added stay (a later batch refused), and with no answer (the network, a 5xx)
          // some batches may have gone in. The form would otherwise save the text from before over them; it keeps what's
          // typed where nothing changed (the page keys it by its saved text).
          router.refresh();
        });
        return;
      }
      commit(() => {
        setOpen(false);
        router.refresh();
      });
      toast.success(`Added ${plural(result.added ?? 0, "pull request")}${addsTo === null ? "" : ` to “${addsTo}”`}`);
    });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (adding) {
          return;
        }
        setOpen(next);
        if (next) {
          setFound(null);
          read();
        }
      }}
    >
      {/* In the section's heading row; its name says what it adds. */}
      <DialogTrigger render={<Button type="button" variant="ghost" size="xs" aria-label="Add changes…" />}>
        <PlusIcon />
        Add
      </DialogTrigger>
      <DialogContent showCloseButton={!adding} className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add changes</DialogTitle>
          <DialogDescription>
            {since ? `Pull requests merged since ${since} that no entry has. ` : "Merged pull requests that no entry has. "}
            {addsTo === null ? "They're added to this draft, a line each." : `They go into “${addsTo}”, which collects merged pull requests, not into this draft.`}
          </DialogDescription>
        </DialogHeader>
        {found?.error && (
          <p role="alert" className="text-sm text-destructive">
            {found.error}
          </p>
        )}
        {!found && (
          <p role="status" className="text-sm text-muted-foreground">
            Reading GitHub…
          </p>
        )}
        {missing && missing.pullRequests.length === 0 && <p className="text-sm text-muted-foreground">Nothing&apos;s missing: every one is in an entry.</p>}
        {missing && missing.pullRequests.length > 0 && (
          <>
            <ul aria-label="Missing pull requests" className="-mx-2 flex max-h-80 flex-col overflow-y-auto">
              {missing.pullRequests.map((pr) => (
                <li key={key(pr)}>
                  <label className="flex items-start gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted">
                    <input
                      type="checkbox"
                      className="mt-0.5 size-4 shrink-0 accent-primary"
                      checked={!unticked.has(key(pr))}
                      onChange={(event) => {
                        const next = new Set(unticked);
                        if (event.target.checked) {
                          next.delete(key(pr));
                        } else {
                          next.add(key(pr));
                        }
                        setUnticked(next);
                      }}
                    />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="break-words">{pr.title}</span>
                      <span className="text-xs break-all text-muted-foreground">
                        {[`${pr.repo}#${pr.number}`, pr.author, formatDate(new Date(pr.mergedAt)), pr.forUsers === false && "Nothing for users"].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            {cost && (
              <p className="text-sm">
                {cost.each === null ? (
                  <>Tuti AI analyses each one, which costs credits. You have {credits(cost.balance)}.</>
                ) : (
                  <>
                    Tuti AI analyses each one: about <strong>{credits(cost.each * picked.length)} credits</strong>, about {credits(cost.each)} a pull request, what a
                    typical one costs. You have {credits(cost.balance)}.
                  </>
                )}
              </p>
            )}
          </>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={adding} onClick={() => setOpen(false)}>
            Cancel
          </Button>
          {missing && missing.pullRequests.length > 0 && (
            <Button type="button" disabled={pending || adding || picked.length === 0} focusableWhenDisabled onClick={add}>
              {adding ? "Adding…" : `Add ${plural(picked.length, "pull request")}`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * What's saved, as Settings → Changelog's form holds it, in its fields' order (useCustomizeForm's `saved`): without AI
 * (`drafting` false) the form has the cover's fields only, and a field listed that it doesn't have would make the page
 * look changed as it opens.
 */
export function changelogStyleSaved({
  drafting,
  tone,
  examples,
  screenshotMarkers,
  coverDesign,
  coverBackground,
}: {
  drafting: boolean;
  tone: string;
  examples: number[];
  screenshotMarkers: boolean;
  coverDesign: CoverDesign | null;
  coverBackground: { id: string; url: string } | null;
}): [name: string, value: string][] {
  return [
    ...(drafting
      ? [
          ["tone", tone] as [string, string],
          ...examples.map((number): [string, string] => ["examples", String(number)]),
          ...(screenshotMarkers ? [["screenshotMarkers", "on"] as [string, string]] : []),
        ]
      : []),
    ["coverDesign", coverDesign ?? ""],
    ["coverBackground", coverBackground?.id ?? ""],
    ["coverBackgroundUrl", coverBackground?.url ?? ""],
  ];
}

/** The most examples a style takes (changelog.updateStyle's MAX_STYLE_EXAMPLES, which checks it). */
const MAX_EXAMPLES = 3;

/**
 * Settings → Changelog, saved by the page's "Save changes": "Drafting with AI" (`drafting`, where the server has AI),
 * the team's instructions (stored as tone notes), up to 3 published entries as examples and the
 * screenshots' markers; then "Cover", the design picked first, each drawn on a sample entry, the team's own background
 * one of them.
 */
export function ChangelogStyleForm({
  projectSlug,
  drafting,
  tone,
  examples,
  screenshotMarkers,
  coverDesign,
  coverBackground,
  published,
}: {
  projectSlug: string;
  /** Whether the server has AI: without, the form shows the covers only. */
  drafting: boolean;
  tone: string;
  /** AI drafts mark where a screenshot belongs. */
  screenshotMarkers: boolean;
  /** The cover design picked first; null for the automatic pick. */
  coverDesign: CoverDesign | null;
  /** The team's image for the Your background design. */
  coverBackground: { id: string; url: string } | null;
  /** The entries picked as examples, by number. */
  examples: number[];
  /** Published entries, newest first; `sample`: one of Home's sample updates, which AI never follows unpicked. */
  published: { number: number; title: string; sample?: boolean }[];
}) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [picked, setPicked] = useState(examples);
  // Saved elsewhere meanwhile (another tab), what isn't edited here follows: the examples as the server sends them…
  const [examplesWere, setExamplesWere] = useState(examples);
  if (examplesWere.join() !== examples.join()) {
    setExamplesWere(examples);
    if ([...picked].sort().join() === [...examplesWere].sort().join()) {
      setPicked(examples);
    }
  }
  // …and the instructions (before the form compares with what's saved, in useCustomizeForm's effect).
  const toneField = useRef<HTMLTextAreaElement>(null);
  const toneWas = useRef(tone);
  useLayoutEffect(() => {
    if (toneField.current?.value === toneWas.current.replace(/\r\n?/g, "\n")) {
      toneField.current.value = tone;
    }
    toneWas.current = tone;
  }, [tone]);
  // …and the screenshots' switch.
  const [marking, setMarking] = useState(screenshotMarkers);
  const [markingWas, setMarkingWas] = useState(screenshotMarkers);
  if (markingWas !== screenshotMarkers) {
    setMarkingWas(screenshotMarkers);
    if (marking === markingWas) {
      setMarking(screenshotMarkers);
    }
  }
  // …and the cover's design and background.
  const [design, setDesign] = useState(coverDesign);
  const [designWas, setDesignWas] = useState(coverDesign);
  if (designWas !== coverDesign) {
    setDesignWas(coverDesign);
    if (design === designWas) {
      setDesign(coverDesign);
    }
  }
  const designField = useRef<HTMLFieldSetElement>(null);
  useFieldChanged(designField, design);
  // Switched or picked before the page hydrated, the switch and the cover's radios show it but the state doesn't, and
  // React would put them back: hydrated, the state follows the page (as Segmented does), and the form hears of it.
  const markingField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (markingField.current && markingField.current.checked !== marking) {
      setMarking(markingField.current.checked);
    }
    const clicked = designField.current?.querySelector<HTMLInputElement>("input:checked");
    if (clicked && clicked.value !== (design ?? "")) {
      setDesign((clicked.value || null) as CoverDesign | null);
    }
    // Once, as the page hydrates: after that, React keeps them as the state says.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The chips' buttons do nothing until hydrated: shown off till then (as ContinueToPortal's), not taking a tap they'd drop.
  const hydrated = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const backgroundId = useId();
  const uploadBackground = useRef<HTMLButtonElement>(null);
  const background = useImageUpload({ projectSlug, name: "coverBackground", id: backgroundId, label: "Cover background", image: coverBackground, onBusy: () => {} });
  const [uploads, setUploads] = useState(0);
  const backgroundOption = useRef<HTMLInputElement>(null);
  const [backgroundWas, setBackgroundWas] = useState(coverBackground);
  // The background shown last: one uploaded here since is picked as the design.
  const [shownWas, setShownWas] = useState(coverBackground?.id);
  if (backgroundWas?.id !== coverBackground?.id) {
    setBackgroundWas(coverBackground);
    // Untouched, or the one just saved (its link as the server gives it, so the form matches what's saved).
    if (background.image?.id === backgroundWas?.id || background.image?.id === coverBackground?.id) {
      background.setImage(coverBackground);
      setShownWas(coverBackground?.id);
    }
  } else if (shownWas !== background.image?.id) {
    setShownWas(background.image?.id);
    if (background.image) {
      setDesign("background");
      setUploads(uploads + 1);
    }
  }
  // Uploaded, Upload's tile is gone: focus that was on it (left on the page's body) goes to the picture it made. Focus
  // moved elsewhere meanwhile (typing in Instructions while it uploads) stays there.
  useEffect(() => {
    if (uploads > 0 && (!document.activeElement || document.activeElement === document.body)) {
      backgroundOption.current?.focus();
    }
  }, [uploads]);
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState("");
  const pick = useRef<HTMLButtonElement>(null);
  // The dialog, opened, has had its pick.
  const done = useRef(false);
  const { state, pending, form } = useCustomizeForm({
    saved: changelogStyleSaved({ drafting, tone, examples, screenshotMarkers, coverDesign, coverBackground }),
    busy: background.uploading,
    save: async (_prev, formData) => {
      // Without AI, the form has the cover only: what drafts follow stays as it is.
      const drafting = formData.has("tone");
      try {
        await trpc.changelogStyle.update.mutate({
          project: projectSlug,
          ...(drafting && {
            tone: String(formData.get("tone")),
            examples: formData.getAll("examples").map(Number),
            screenshotMarkers: formData.get("screenshotMarkers") === "on",
          }),
          coverDesign: String(formData.get("coverDesign") ?? "") as CoverDesign | "",
          coverBackground: String(formData.get("coverBackground") ?? "") || null,
        });
      } catch (error) {
        const message = errorMessage(error);
        toast.error(message);
        return { error: message };
      }
      toast.success("Changelog saved");
      router.refresh();
      return {};
    },
  });
  // The picks still published (one unpublished since doesn't count), in the changelog's order whatever the order
  // picked, so the same examples are never a change to save.
  const chosen = published.filter((entry) => picked.includes(entry.number));
  // Chips come and go without anyone typing: the form is told, for "Save changes".
  useFieldChanged(pick, `${chosen.map((entry) => entry.number).join()} ${marking}`);
  // No more to pick: 3 are, or every published entry is.
  const full = chosen.length >= Math.min(MAX_EXAMPLES, published.length);
  const words = query.trim().toLowerCase();
  const matches = published.filter((entry) => !picked.includes(entry.number) && entry.title.toLowerCase().includes(words));

  return (
    // Locked while saving: an edit made then wouldn't be in what's saved. `inert`, not disabled fields: those would
    // drop out of what the form holds, which "Save changes" compares with what's saved.
    <form {...form} inert={pending} className="flex flex-col gap-7">
      {drafting && (
        <SettingsCard id="drafting" title="Drafting with AI">
          <SettingBlock className="gap-2">
            <label htmlFor="style-tone" className="font-medium">
              Instructions
            </label>
            <Textarea
              ref={toneField}
              id="style-tone"
              name="tone"
              defaultValue={tone}
              maxLength={4000}
              placeholder="Friendly, short sentences, no jargon. Address the reader as you."
              aria-invalid={state.error ? true : undefined}
              aria-describedby={state.error ? "style-error" : undefined}
            />
            {state.error && <FieldError id="style-error">{state.error}</FieldError>}
          </SettingBlock>
          <SettingRow
            label={
              <>
                Style examples{" "}
                {published.length > 0 && (
                  <span className="font-normal text-muted-foreground tabular-nums">
                    {chosen.length}/{MAX_EXAMPLES}
                  </span>
                )}
              </>
            }
            description={published.length === 0 ? "Publish an entry to use it as an example." : "Entries that read the way you like."}
            // What drafts follow meanwhile (writingStyle): said only where there's an entry of the team's own to follow.
            info={chosen.length === 0 && published.some((entry) => !entry.sample) ? "With none picked, AI follows your three latest published entries." : undefined}
          >
            {published.length > 0 && (
              <div className="flex min-w-0 flex-wrap items-center gap-1.5 @min-[34rem]/settings:max-w-[26rem] @min-[34rem]/settings:justify-end">
                <ul aria-label="Style examples" className="contents">
                  {chosen.map((entry) => (
                    <li key={entry.number} className="flex max-w-full items-center gap-0.5 rounded-lg bg-muted py-0.5 pr-0.5 pl-2.5 text-sm">
                      <input type="hidden" name="examples" value={entry.number} />
                      {/* A long title wraps: cut short, two that start alike would read the same. */}
                      <span className="min-w-0 break-words">{entry.title}</span>
                      <button
                        type="button"
                        aria-label={`Remove ${entry.title}`}
                        // Off until hydrated, but still in the tab order (like Pick's focusableWhenDisabled): a click before then does nothing.
                        aria-disabled={!hydrated || undefined}
                        className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-disabled:opacity-50"
                        onClick={() => {
                          // From what still shows: an example unpublished meanwhile is gone for good, republished or not.
                          setPicked(chosen.filter((other) => other.number !== entry.number).map((other) => other.number));
                          // Its button is gone: focus goes to Pick, not to the top of the page.
                          pick.current?.focus();
                        }}
                      >
                        <XIcon aria-hidden className="size-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
                <Button
                  ref={pick}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  aria-label="Pick a style example"
                  // Focusable all the same (removing a chip sends focus here).
                  disabled={full || !hydrated}
                  focusableWhenDisabled
                  onClick={() => {
                    done.current = false;
                    setQuery("");
                    setPicking(true);
                  }}
                >
                  <PlusIcon />
                  Pick
                </Button>
              </div>
            )}
          </SettingRow>
          <SettingRow
            label="Mark where screenshots go"
            htmlFor="style-screenshots"
            description="A draft leaves a line where a picture belongs, to replace before publishing."
            info="AI can't take screenshots. With this on, a draft has a line like [Screenshot: the new theme menu] where one would help, and the entry can't be published while such a line is left."
            inline
          >
            <Switch ref={markingField} id="style-screenshots" autoComplete="off" aria-describedby="style-screenshots-description" name="screenshotMarkers" checked={marking} onChange={(event) => setMarking(event.target.checked)} />
          </SettingRow>
        </SettingsCard>
      )}
      <SettingsCard id="cover" title="Cover" info="Picked first when you publish an entry without a cover, or make one. Automatic is Screenshot when the entry has a large enough image, else Title.">
        <SettingBlock>
          <fieldset ref={designField} className="grid grid-cols-2 gap-x-3 gap-y-4 @min-[34rem]/settings:grid-cols-3">
            <legend className="sr-only">Cover picked first</legend>
            {([null, "title", "screenshot", "sections", "pattern", ...(background.image ? (["background"] as const) : [])] as const).map((each) => (
              <div key={each ?? "automatic"} {...(each === "background" && background.drop)} className="flex min-w-0 flex-col gap-1.5">
                <label className={cn(coverOption, "text-sm")}>
                  <input ref={each === "background" ? backgroundOption : undefined} type="radio" name="coverDesign" value={each ?? ""} className="peer sr-only" checked={design === each} autoComplete="off" onChange={() => setDesign(each)} />
                  {each === null ? (
                    <span aria-hidden className={cn(coverPicture, "flex items-center justify-center text-muted-foreground")}>
                      <SparklesIcon className="size-5" />
                    </span>
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element -- drawn for this project by Settings' preview route
                    <img
                      src={`/app/${projectSlug}/settings/changelog/cover/${each}${each === "background" ? `?background=${background.image!.id}` : ""}`}
                      alt=""
                      width={800}
                      height={420}
                      className={coverPicture}
                    />
                  )}
                  {each === null ? "Automatic" : COVER_DESIGN_NAMES[each]}
                </label>
                {each === "background" && (
                  <div className="-mt-1 flex items-center gap-1">
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      className="h-auto px-0"
                      aria-label="Replace cover background"
                      disabled={background.uploading}
                      focusableWhenDisabled
                      onClick={background.pick}
                    >
                      {background.uploading ? "Uploading…" : "Replace"}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label="Remove cover background"
                      title="Remove"
                      disabled={background.uploading}
                      focusableWhenDisabled
                      onClick={() => {
                        // Its design goes with it, and focus to Upload, which takes its place.
                        flushSync(() => {
                          background.setImage(null);
                          if (design === "background") {
                            setDesign(null);
                          }
                        });
                        uploadBackground.current?.focus();
                      }}
                    >
                      <XIcon />
                    </Button>
                  </div>
                )}
              </div>
            ))}
            {!background.image && (
              <div {...background.drop} className="flex min-w-0 flex-col gap-1.5">
                {/* Unstyled (Base UI's), so it looks like the pictures beside it. */}
                <ButtonPrimitive
                  ref={uploadBackground}
                  type="button"
                  aria-label="Upload Your background"
                  // Off while one uploads, yet focusable: focus stays here through the upload, "Uploading…" read below.
                  disabled={background.uploading}
                  focusableWhenDisabled
                  onClick={background.pick}
                  className={cn(coverOption, "text-left text-sm outline-none focus-visible:*:first:ring-2 focus-visible:*:first:ring-ring")}
                >
                  <span
                    className={cn(
                      coverPicture,
                      "flex items-center justify-center gap-1.5 border-dashed bg-transparent text-muted-foreground transition-colors hover:bg-muted",
                      background.dragging && "bg-soft",
                    )}
                  >
                    <UploadIcon className="size-4" />
                    {background.uploading ? "Uploading…" : "Upload"}
                  </span>
                  Your background
                </ButtonPrimitive>
              </div>
            )}
          </fieldset>
          {background.inputs}
          {background.uploading && (
            <p role="status" className="sr-only">
              Uploading…
            </p>
          )}
          {background.error && <FieldError>{background.error}</FieldError>}
        </SettingBlock>
      </SettingsCard>
      {/* Outside the form in the page (a portal): typing in its search isn't a change to save. */}
      <Dialog open={picking} onOpenChange={setPicking}>
        {/* Closed, by a pick or without one, focus goes back to Pick. */}
        <DialogContent finalFocus={pick}>
          <DialogHeader>
            <DialogTitle>Pick a style example</DialogTitle>
            <DialogDescription>A published entry that reads the way you like.</DialogDescription>
          </DialogHeader>
          <Input autoFocus placeholder="Search by title" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search published entries" autoComplete="off" />
          <ul className="-mx-2 max-h-72 overflow-y-auto">
            {matches.map((entry) => (
              <li key={entry.number}>
                <button
                  type="button"
                  className="w-full rounded-md px-2 py-2 text-left text-sm break-words hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                  onClick={() => {
                    // One pick a time it's opened: a second press while it closes would pick the entry that moved up.
                    if (!done.current) {
                      done.current = true;
                      setPicked([...chosen.map((other) => other.number), entry.number]);
                      setPicking(false);
                    }
                  }}
                >
                  {entry.title}
                </button>
              </li>
            ))}
            {matches.length === 0 && <li className="px-2 py-2 text-sm text-muted-foreground">No matching entries.</li>}
          </ul>
        </DialogContent>
      </Dialog>
    </form>
  );
}

/**
 * Draft with AI, publish (or take down) and delete an entry. An AI draft replaces
 * the text and publishing emails people, so they ask first, like deleting.
 */
/**
 * The top bar's "More actions" › Send test email: the entry as saved, emailed as subscribers get it to whoever clicks, at
 * their own address (changelog.sendTest). With changes not saved yet (or saving), it asks for a save first.
 */
export function ChangelogTestEmail({ projectSlug, number }: { projectSlug: string; number: number }) {
  const [pending, startTransition] = useTransition();
  const save = useEditorSave();
  const saving = useContext(ChangelogSavingContext);
  // What the email shows: its text, featured image and date.
  const unsaved = saving && (saving.textChanged || saving.coverChanged || saving.dateChanged);
  return (
    <Button
      variant="ghost"
      disabled={pending}
      focusableWhenDisabled
      className="h-auto justify-start gap-1.5 rounded-md px-1.5 py-1 font-normal"
      onClick={() =>
        unsaved
          ? toast.error("Save your changes first: the test email sends the saved entry.")
          : startTransition(async () => {
              const result = await save((trpc) => trpc.changelog.sendTest.mutate({ project: projectSlug, number }));
              if (result.error) {
                toast.error(result.error);
              } else {
                toast.success(`Test email sent to ${result.value!.to}`);
              }
            })
      }
    >
      {pending ? <LoaderCircleIcon className="animate-spin" /> : <MailIcon />}
      Send test email
    </Button>
  );
}

export function ChangelogEntryActions({
  projectSlug,
  number,
  title,
  published,
  postCount,
  subscribers = 0,
  emailedSubscribers = false,
  subscribersLeft = 0,
  emails,
  sample = false,
  importedOn = null,
  canDraftWithAi,
  aiPaused = false,
  unwritten,
  markers = [],
  covers = null,
  generator = null,
  emailOnly = false,
  part,
}: {
  projectSlug: string;
  number: number;
  title: string;
  published: boolean;
  /** Saved as email-only: the Publish dialog says it's listed nowhere. */
  emailOnly?: boolean;
  /** Lines an AI draft left for the team to fill in ("[Check: …]", "[Screenshot: …]"), still in the saved text: it isn't published with them. */
  markers?: string[];
  /** The entry has no cover and one can be composed: the Publish dialog offers its designs, with one picked. */
  covers?: CoverChoices | null;
  /** With `covers`, its Generate (an AI image, as the featured image's); null where the server can't make images. */
  generator?: ImageGeneratorProps | null;
  /** How many posts publishing moves to Completed (not those Completed or Closed already). */
  postCount: number;
  /** How many people confirmed they want the changelog by email. */
  subscribers?: number;
  /** Emailed to subscribers already: publishing again doesn't, except to those it's still to go to (`subscribersLeft`). */
  emailedSubscribers?: boolean;
  subscribersLeft?: number;
  /** How many people publishing emails that what they asked for shipped (emailedOnCompletion: never for sample posts). */
  emails: number;
  /** Sample content (server/sample-content.ts): published, never announced. */
  sample?: boolean;
  /** Imported as a draft though it was published there: the day publishing dates it (that day there, or one the team picked), not announcing it. */
  importedOn?: string | null;
  /** AI is set up on this server and the entry is a draft: Draft with AI's dialog (its button here only while `unwritten`, in Ask AI's dialog otherwise). */
  canDraftWithAi: boolean;
  /** The project is out of credits: Draft with AI shows, disabled. */
  aiPaused?: boolean;
  /** Not written yet (onlyPullRequestTitles): its text is still the pull requests' titles, Autopilot's line for each, or empty. Draft with AI leads, and Publish asks first. */
  unwritten?: "titles" | "lines" | "empty";
  /** Delete (behind the top bar's "More actions"), or Draft with AI, Save and Publish / Unpublish (in the bar). */
  part: "delete" | "publish";
}) {
  const [pending, startTransition] = useTransition();
  // The top bar's actions running: the Save buttons wait (ChangelogSaving).
  const saving = useContext(ChangelogSavingContext);
  const drafting = saving?.drafting ?? false;
  const setDrafting = (open: boolean) => saving?.setDrafting(open);
  // Draft with AI, Publish and Unpublish wait for a save too: run meanwhile, either could undo the other's posts or text.
  // And for the cover's upload: Publish publishes what's saved, so it would go out without it.
  const busy = pending || (saving?.pending ?? false) || (saving?.uploading ?? false);
  // As picked in the sidebar's Published in (WhoSeesIt).
  const announce = saving?.announce ?? { email: true, markNew: true };
  // Nobody to email (or emailed before): it isn't, and the sidebar says so once it's published.
  const emailing = announce.email && subscribers > 0 && !emailedSubscribers;
  // Pull requests' titles aren't release notes: writing them is the next step, not publishing them.
  // Text this release's editor can't show isn't rewritten by AI either (ChangelogForm's onUnreadable).
  const locked = saving?.locked ?? false;
  // Who it's for, or its publish date, changed and isn't saved: Publish would go by what's saved.
  const groupsUnsaved = (saving?.groupsChanged || saving?.dateChanged) ?? false;
  const aiFirst = unwritten !== undefined && canDraftWithAi && !aiPaused && !locked;
  // Sample entries go out without announcing (changelog.publish): no subscriber is emailed.
  const summary = publishSummary({
    email: !sample && announce.email,
    subscribers,
    emailedSubscribers: !sample && emailedSubscribers,
    subscribersLeft: sample ? 0 : subscribersLeft,
    posts: postCount,
    asked: emails,
    emailOnly,
  });
  // The cover Publish adds (the entry's own design until they pick), "generate" (the image made with AI), or "none".
  const [pickedCover_, setPickedCover] = useState<CoverDesign | "none" | "generate">();
  // Draft with AI's instructions: kept while its dialog is closed, emptied once they're used.
  const [instructions, setInstructions] = useState("");
  // Not over a featured image the form has and hasn't saved yet: Publish publishes what's saved, and theirs stays theirs.
  const cover = covers && !saving?.coverChanged && pickedCover(covers, pickedCover_);
  const withCover = cover && cover !== "none" && cover !== "generate" ? cover : undefined;
  // Generate's image (images.generate, as the featured image's Generate), kept while the page is open; Publish waits while
  // it's picked and still being made.
  const trpc = useTRPCClient();
  const [generated, setGenerated] = useState<PickedImage | null>(null);
  const [generatingCover, startGenerating] = useTransition();
  const coverImage = cover === "generate" ? generated?.id : undefined;
  const waitingForCover = cover === "generate" && (generatingCover || !generated);
  useEffect(() => {
    if (part === "publish") {
      saving?.setPublishing(pending);
    }
  }, [saving, part, pending]);
  const save = useEditorSave();
  const router = useRouter();
  // Done, what it changed and the page read again land in one commit (#1307): Delete goes back to the list instead.
  const run = (action: (trpc: TrpcClient) => Promise<unknown>, done: string, onDone?: () => void, then?: string) =>
    startTransition(async () => {
      const result = await save(action);
      if (result.error) {
        toast.error(result.error);
      } else {
        commit(() => {
          onDone?.();
          if (then) {
            router.push(then);
          } else {
            router.refresh();
          }
        });
        toast.success(done);
      }
    });

  if (part === "delete") {
    return (
      <AlertDialog>
        {/* A row of the "More actions" menu, as a destructive DropdownMenuItem looks; on its tint the text is the darker red (4.5:1). */}
        <AlertDialogTrigger
          render={
            <Button
              variant="ghost"
              disabled={pending}
              className="h-auto gap-1.5 rounded-md px-1.5 py-1 font-normal text-destructive hover:bg-destructive/10 hover:text-destructive-foreground focus-visible:bg-destructive/10 focus-visible:text-destructive-foreground aria-expanded:bg-destructive/10 aria-expanded:text-destructive-foreground dark:hover:bg-destructive/20 dark:focus-visible:bg-destructive/20"
            />
          }
        >
          Delete
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              It&apos;s removed from the changelog{published ? " on your portal" : ""}. Posts keep their status.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={pending} onClick={() => run((trpc) => trpc.changelog.delete.mutate({ project: projectSlug, number }), "Deleted", undefined, `/app/${projectSlug}/changelog`)}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }
  const generateCover = () => {
    // A failure leaves the pick it had (a design, or the image before when it's tried again).
    const before = cover || undefined;
    setPickedCover("generate");
    startGenerating(async () => {
      const result = await trpc.images.generate
        .mutate({
          project: projectSlug,
          prompt: coverPrompt(title),
          width: 1200,
          height: 630,
          references: [...(generator?.logo ? [generator.logo] : []), ...(generator?.bodyImages ?? [])].slice(0, MAX_IMAGE_REFERENCES).map((each) => each.id),
        })
        .then(
          (image) => ({ image, error: undefined, outOfCredits: false }),
          (error: unknown) => ({ image: undefined, error: errorMessage(error, "Couldn't reach Tuti. Try again."), outOfCredits: error instanceof TRPCClientError && error.data?.httpStatus === 402 }),
        );
      commit(() => {
        if (result.image) {
          setGenerated({ id: result.image.id, url: result.image.url });
          // It spent credits: the page read again says so once none are left (as the featured image's Generate).
          router.refresh();
        } else {
          setPickedCover((now) => (now === "generate" ? before : now));
          if (result.outOfCredits) {
            router.refresh();
          }
        }
      });
      if (result.error) {
        toast.error(result.error);
      }
    });
  };
  // Sent trimmed, and left out when there are none (changelog.draft's instructions).
  const draft = () =>
    run((trpc) => trpc.changelog.draft.mutate({ project: projectSlug, number, instructions: instructions.trim() || undefined }), "Drafted with AI", () => {
      // Not there yet (the text was unwritten), or about to be made again (the new text remounts the form, often
      // after the dialog has given the focus back to the button it replaces): it takes the focus as it shows.
      askAiFocus.expect(number);
      setDrafting(false);
      setInstructions("");
    });
  const draftWithAi = canDraftWithAi && (
    // Open while the model writes (a few seconds), closed once the new text is in.
    <AlertDialog key="draft" open={drafting} onOpenChange={setDrafting}>
      {/* Its button while the text isn't written; once it is, the header's Ask AI offers it in its dialog. */}
      {unwritten && (
        <AlertDialogTrigger render={<Button variant="outline" disabled={busy || aiPaused || locked} focusableWhenDisabled />}>
          <SparklesIcon />
          Draft with AI
        </AlertDialogTrigger>
      )}
      {/* Written now (its button gone), or opened from Ask AI's dialog: focus goes back to Ask AI's button. As wide and roomy as its mock (440px, 20px in). */}
      <AlertDialogContent className="gap-4.5 p-5 sm:max-w-110" finalFocus={() => document.getElementById(ASK_AI_BUTTON) ?? true}>
        <AlertDialogHeader className="flex-row items-start gap-3">
          <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-soft text-soft-foreground ring-1 ring-primary/25">
            <SparklesIcon className="size-4" />
          </span>
          <div className="flex flex-col gap-1">
            <AlertDialogTitle>Draft with AI</AlertDialogTitle>
            <AlertDialogDescription>Replaces the current text, including unsaved changes.</AlertDialogDescription>
          </div>
        </AlertDialogHeader>
        <Field>
          <div className="flex items-baseline justify-between gap-2">
            <FieldLabel htmlFor={`draft-instructions-${number}`}>Instructions</FieldLabel>
            <span className="text-xs text-muted-foreground">Optional</span>
          </div>
          {/* Several lines (Enter is a new line); Ctrl/⌘+Enter drafts, as the button does. */}
          <Textarea
            id={`draft-instructions-${number}`}
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !busy && !locked) {
                event.preventDefault();
                draft();
              }
            }}
            readOnly={pending}
            maxLength={MAX_DRAFT_INSTRUCTIONS}
            placeholder={'e.g. "Lead with the new inbox, keep it short"'}
            // It grows with its text up to a point, then scrolls: a long instruction keeps Generate draft on a phone's screen.
            className="max-h-[min(10rem,25dvh)] min-h-20 overflow-y-auto"
          />
        </Field>
        <AlertDialogFooter className="-mx-5 -mb-5 px-5 py-3.5">
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={busy || locked} focusableWhenDisabled onClick={draft}>
            <SparklesIcon aria-hidden />
            {pending ? "Drafting…" : "Generate draft"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  const publishOrUnpublish = published ? (
    <Button key="publish" variant="outline" disabled={busy} focusableWhenDisabled onClick={() => run((trpc) => trpc.changelog.unpublish.mutate({ project: projectSlug, number }), "Unpublished")}>
      Unpublish
    </Button>
  ) : (
    <AlertDialog key="publish">
      {/* Off while busy, but keeping the keyboard's focus. */}
      <AlertDialogTrigger render={<Button disabled={busy} focusableWhenDisabled />}>Publish</AlertDialogTrigger>
      {/* With the cover's designs it can be taller than a phone's screen: it scrolls, so Publish is in reach. Wider with
          them, so the designs fit in one row (four of them with Generate). */}
      <AlertDialogContent className={cn("max-h-[calc(100dvh-2rem)] overflow-y-auto", covers && (generator ? "sm:max-w-lg" : "sm:max-w-md"))}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {markers.length > 0
              ? markers.length === 1
                ? "Replace a line before publishing"
                : `Replace ${markers.length} lines before publishing`
              : saving?.noGroupPicked
                ? "Pick a group before publishing"
                : groupsUnsaved
                  ? "Save before publishing"
                : `Publish “${title}”?`}
          </AlertDialogTitle>
          {/* The lines are the team's text, any length (a link, a line of code): they wrap anywhere, or the dialog would be as wide as the longest. */}
          {/* A div, so the note on text not written yet is in it too: all of it is read out as the dialog opens. */}
          <AlertDialogDescription render={<div />} className={cn("flex flex-col gap-3", markers.length > 0 && "wrap-anywhere")}>
            {/* Said first, and in the description, which is read out as the dialog opens: what the draft left to fill in, named so it's found in the text. */}
            {markers.length === 0 && groupsUnsaved ? (
              <p>
                {saving?.noGroupPicked
                  ? `“${title}” is for some groups, but none is picked. Pick one, or choose Everyone.`
                  : saving?.groupsChanged
                    ? `You changed who “${title}” is for or where it goes and haven't saved it. Save, then publish.`
                    : `You picked a publish date for “${title}” and haven't saved it. Save, then publish.`}
              </p>
            ) : markers.length > 0 ? (
              <p>{`“${title}” still has ${markers.length === 1 ? "a line" : "lines"} left to fill in: ${markers.join(" ")} Replace or remove ${markers.length === 1 ? "it" : "them"}, save, then publish.`}</p>
            ) : (
              <p>
                {summary.start}
                {summary.count && (
                  <Popover>
                    <PopoverTrigger openOnHover className="rounded-sm text-foreground underline decoration-dotted underline-offset-3 outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      {summary.count}
                    </PopoverTrigger>
                    <PopoverContent className="max-w-72 p-3 text-sm">{summary.who}</PopoverContent>
                  </Popover>
                )}
                .{sample && " Sample updates are published without announcing."}
                {importedOn && ` Published before you imported it, it's dated ${importedOn} and isn't announced.`}
              </p>
            )}
            {/* Not written yet: said in one tinted line, with Draft with AI beside it (it closes this dialog and opens its own, which says what it replaces). */}
            {unwritten && markers.length === 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-highlight px-3 py-2 text-sm text-highlight-foreground">
                <p className="flex-1">
                  {unwritten === "titles"
                    ? "Its text is still the pull requests' titles."
                    : unwritten === "lines"
                      ? "Its text is still Tuti AI's lines, one per pull request."
                      : "It has no text yet, only its pull requests."}
                </p>
                {aiFirst && (
                  <AlertDialogCancel variant="link" className="h-auto p-0 font-medium text-highlight-foreground underline" onClick={() => setDrafting(true)}>
                    Draft with AI first
                  </AlertDialogCancel>
                )}
              </div>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {/* No cover yet: its designs, drawn for this entry, with one picked already (not while lines are left to fill in: it can't be published). */}
        {covers && cover && markers.length === 0 && (
          <CoverDesigns
            projectSlug={projectSlug}
            number={number}
            covers={covers}
            value={cover}
            onChange={setPickedCover}
            none
            generate={generator ? { image: generated, running: generatingCover, paused: generator.paused, onGenerate: generateCover } : undefined}
            className="grid-cols-3 sm:grid-cols-4"
          />
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          {/* A sample entry is never announced or emailed (changelog.publish), and an imported one isn't announced the first time (emailed as picked); a real one goes as the sidebar has it. */}
          <AlertDialogAction
            // Off while lines are left to fill in, but in the keyboard's reach: the description says why.
            disabled={busy || markers.length > 0 || groupsUnsaved || waitingForCover}
            focusableWhenDisabled
            onClick={() =>
              sample || importedOn
                ? run((trpc) => trpc.changelog.publishWithCover.mutate({ project: projectSlug, number, announce: false, emailSubscribers: !sample && emailing, cover: withCover, coverImage }), !sample && emailing ? "Published" : "Published without announcing")
                : // An email-only entry is in no widget: never announced (marked new), whatever the box said before.
                  run(
                    (trpc) => trpc.changelog.publishWithCover.mutate({ project: projectSlug, number, announce: announce.markNew && !emailOnly, emailSubscribers: emailing, cover: withCover, coverImage }),
                    "Published",
                  )
            }
          >
            Publish
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  // Its buttons sit with the page's other actions (in the pane's header, PageActions), in the top bar or the phone menu:
  // Draft with AI, Save, then Publish (the one filled button) or Unpublish.
  return (
    <div className="contents">
      {draftWithAi}
      <ChangelogSaveButton />
      {publishOrUnpublish}
    </div>
  );
}
