"use client";

import { IconTooltip } from "@/components/icon-tooltip";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { Extension } from "@tiptap/core";
import { Placeholder } from "@tiptap/extensions";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { type Editor, EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import {
  CODE_TABS_EDIT,
  editorWidth,
  imageKey,
  isMediaId,
  isPixelSize,
  newTabLabel,
  extensions,
  IMAGE_ALIGNMENTS,
  IMAGE_SIZES,
  MAX_IMAGE_SIZE,
  isCodeFilename,
  isEmptyDoc,
  isSafeLink,
  MAX_ALT_LENGTH,
  MAX_CODE_TABS,
  MAX_FILENAME_LENGTH,
  parseVideoUrl,
  readableBy,
  readablePart,
  type Doc,
  type MediaUrls,
  type Profile,
  TableOfContents,
  UPLOAD_FILE_TYPES,
  UPLOAD_VIDEO_TYPES,
  videoKey,
} from "@tuti/content";
import { cn } from "cn";
import {
  AlignCenterIcon,
  AlignLeftIcon,
  AlignRightIcon,
  AppWindowIcon,
  BoldIcon,
  CodeIcon,
  FootprintsIcon,
  Heading2Icon,
  Heading3Icon,
  ImageIcon,
  ItalicIcon,
  LinkIcon,
  ListCollapseIcon,
  ListIcon,
  ListOrderedIcon,
  type LucideIcon,
  MinusIcon,
  PaperclipIcon,
  QuoteIcon,
  SparklesIcon,
  SquareCodeIcon,
  TableIcon,
  TableOfContentsIcon,
  TextIcon,
  VideoIcon,
} from "lucide-react";
import { createPortal } from "react-dom";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";

import { fillInsPlugin } from "@/components/fill-in-marks";
import { verificationPlugin, type VerificationFinding } from "@/components/verification-marks";
import { useEditorSlot } from "@/components/use-editor-slot";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { EditorTableOfContents } from "@/components/rich-editor-toc";
import { ASK_AI, type AskAiSetup, useAskAi } from "@/components/ask-ai";
import { type GeneratedImage, ImageGenerator, type ImageEditing, type KeptTries, type Try } from "@/components/image-generator";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { MIN_GENERATED_SIDE } from "@/lib/image-limits";
import { useTRPCClient } from "@/components/trpc";
import { uploadFile, uploadImage, type UploadFailure } from "@/lib/upload-image";

/** What the file picker offers for attachments and videos (the server checks each file too). */
const FILE_ACCEPT = [...Object.keys(UPLOAD_FILE_TYPES), ...Object.keys(UPLOAD_VIDEO_TYPES)]
  .map((extension) => `.${extension}`)
  .join(",");

type Prompt = "link" | "video" | "alt" | "filename";
export { BARE_TITLE } from "@/components/article-editor-layout";
/** Where images can be uploaded to; without it, the editor has no images. */
/** `mediaUrls`: signed URLs of the images in `initial` (server/media-urls.ts); new uploads add theirs. */
export type EditorUploads = { projectSlug: string; mediaUrls: MediaUrls };
/** How many of the pictures pasted, dropped or picked together upload at once: each is decoded whole in the worker, which other projects' pictures share. */
const PICTURES_TOGETHER = 3;

/**
 * The rich text editor for one content profile (see @tuti/content). It submits the
 * document as JSON in a hidden input called `name` (empty when there's nothing in it);
 * the server validates it against the same profile. Remount it (change its `key`) to clear it.
 * `initial` is what it starts with (editing something saved). `bare` is the distraction-free
 * look of long writing: no box and no toolbar, the text set as it's published; blocks come from a
 * menu that typing / at the start of a line opens, and formatting from a bar over selected text.
 */
/** An editor's placeholder as its props say it now (see "placeholderNow"). */
const PLACEHOLDER_NOW = new PluginKey<null>("placeholderNow");

/** The images a try is being made for, and each one's last error, kept by the image (its root) it was made for. */
/**
 * Where the image at `pos` (an upload, `mediaId`) is after `transaction`, or -1 once it's gone. Followed through its own
 * node being replaced by one the same size (its alt text, size or alignment changed) and through a move within the
 * transaction (a drag: taken out, and a copy of its upload put in that wasn't there before).
 */
function followImage(transaction: Transaction, pos: number, mediaId: string): number {
  if (pos < 0) {
    return pos;
  }
  let at = pos;
  for (const step of transaction.steps) {
    const map = step.getMap();
    const mapped = map.mapResult(at);
    if (!mapped.deleted) {
      at = mapped.pos;
      continue;
    }
    let kept = -1;
    map.forEach((oldStart, oldEnd, newStart, newEnd) => {
      if (oldStart <= at && at < oldEnd && newEnd - newStart === oldEnd - oldStart) {
        kept = newStart + (at - oldStart);
      }
    });
    at = kept;
    if (at < 0) {
      break;
    }
  }
  if (at >= 0) {
    return at;
  }
  // Moved: the one copy of its upload this transaction put in (each copy there before, mapped, is accounted for).
  const isIt = (node: ProseMirrorNode) => node.type.name === "image" && node.attrs.mediaId === mediaId;
  const before = new Set<number>();
  transaction.before.descendants((node, place) => {
    if (isIt(node) && place !== pos) {
      const mapped = transaction.mapping.mapResult(place);
      if (!mapped.deleted) {
        before.add(mapped.pos);
      }
    }
  });
  const added: number[] = [];
  transaction.doc.descendants((node, place) => {
    if (isIt(node) && !before.has(place)) {
      added.push(place);
    }
  });
  return added.length === 1 ? added[0]! : -1;
}

type PageTries = { tries: Try[]; generating: string[]; errors: Record<string, string> };
/**
 * The AI tries made in each project's editors since the page loaded, and which are being made: outside the editor, so
 * a save that draws it again, or an article's new address, keeps them; one list for all of its images (each was paid for).
 */
const pageTries = new Map<string, PageTries>();
/** The editors showing them: each drawn again when they change, so one made again while a try was being made gets it. */
const pageListeners = new Set<() => void>();
/** For tests: every page's tries forgotten. */
export const forgetPageTries = () => pageTries.clear();

/** What a form's `onCreate` and `onChange` read a document with, from here: the form's own script doesn't have the formats. */
const readWith = (editor: Editor) => ({ isEmptyDoc, readable: (doc: Doc) => readableBy(editor.schema, doc) });

export function RichEditor({
  profile,
  name,
  placeholder,
  label,
  labelledBy,
  lang,
  invalid,
  describedBy,
  hintId,
  uploads,
  mediaUrls: shown,
  initial,
  editorRef: outerRef,
  onMediaUrls,
  onChange,
  onCreate,
  onReadable,
  bare = false,
  textClassName,
  toolbarId,
  toolbarEnd,
  findings,
  imageEditing,
  askAi,
  readOnly = false,
}: {
  /** Locked for now, and announced so (a save in flight: what's typed then would be lost when its form is made afresh). */
  readOnly?: boolean;
  profile: Profile;
  name: string;
  placeholder?: string;
  /** Accessible name, when there's no visible label (otherwise use labelledBy). */
  label?: string;
  /** The text's language, on the text alone (not the toolbar's or the menus' English). */
  lang?: string;
  labelledBy?: string;
  invalid?: boolean;
  /** Id of the element with the error text, while `invalid`. */
  describedBy?: string;
  /** Id of a note about the text box that's always part of its description (not only while `invalid`). */
  hintId?: string;
  uploads?: EditorUploads;
  /** Signed URLs of the images in `initial`, without uploads (who may not add images still sees those already there). */
  mediaUrls?: MediaUrls | null;
  initial?: Doc;
  /** Set to the editor once it's created, for tools outside it (e.g. the changelog's AI helpers). */
  editorRef?: React.RefObject<Editor | null>;
  /** The addresses of media added here (uploads, made images), as each is added: before it's in the text. */
  onMediaUrls?: (urls: MediaUrls) => void;
  /** Called on every change to the document. */
  onChange?: (editor: Editor, read: ReturnType<typeof readWith>) => void;
  /** Called once the editor is made (in the browser, after the page is ready). */
  onCreate?: (editor: Editor, read: ReturnType<typeof readWith>) => void;
  /**
   * Called as the editor is made: whether it can read its text. If not, it shows what it can, read-only, and its form
   * doesn't submit.
   */
  onReadable?: (readable: boolean) => void;
  bare?: boolean;
  /** A bare editor's text in the style it's published in (docs/design.md, Type scale), in place of its 16px. */
  textClassName?: string;
  /** A pinned formatting row owned by an article editor, outside its scrolling text. */
  toolbarId?: string;
  toolbarEnd?: ReactNode;
  findings?: VerificationFinding[];
  /** "Edit with AI" on its images (AI images, the team's); null where the server can't make them. `title`: what it's in. */
  imageEditing?: (ImageEditing & { title?: string }) | null;
  /** Ask AI on selected text (the team's), where the server has AI; null or left out, there's none. */
  askAi?: AskAiSetup | null;
}) {
  // The page's words: the portal's in its language (a post or comment box), the app's English (the root layout's messages).
  const t = useTranslations("editor");
  const toolbarHost = useEditorSlot(toolbarId);
  const [value, setValue] = useState(initial && !isEmptyDoc(initial) ? JSON.stringify(initial) : "");
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [uploading, setUploading] = useState(0);
  // The saved text has something this editor doesn't know (saved by a newer release, while a deploy runs both): shown
  // read-only, and its form doesn't submit, so a save from here can't replace text this page never had.
  const [unreadable, setUnreadable] = useState(false);
  // Read by the editor's handlers, which don't see the state above until it renders.
  const unreadableRef = useRef(false);
  const unreadableNote = useId();
  /** File attachments uploading (articles); `uploading` counts them too. */
  const [attaching, setAttaching] = useState(0);
  /** The last upload's failure: `ours`, said in the page's language; else the server's words, English (L5). */
  const [uploadError, setUploadError] = useState<{ text: string; ours: boolean }>();
  const failed = (result: UploadFailure, file: File) =>
    setUploadError(
      result.reason
        ? { text: result.reason === "unusable" ? t("imageUnusable", { name: file.name }) : t(result.reason === "tooLong" ? "imageTooLong" : "uploadFailed"), ours: true }
        : { text: result.error, ours: false },
    );
  /** Someone tried to submit while images were uploading. */
  const [held, setHeld] = useState(false);
  const canUpload = !!uploads;
  const trpc = useTRPCClient();
  // Files are attached to articles only.
  const canAttach = profile === "article" && !!uploads;
  // The image node reads these as it draws, so uploads add their URLs here first.
  const [mediaUrls] = useState(() => new Map(Object.entries(uploads?.mediaUrls ?? shown ?? {})));
  /** Media added here: its addresses known to the editor, and told (onMediaUrls). */
  const learn = (urls: MediaUrls) => {
    Object.entries(urls).forEach(([key, url]) => mediaUrls.set(key, url));
    onMediaUrls?.(urls);
  };

  /** A new paste, drop or pick forgets the last one's error (once, so images' errors stay when files follow). */
  const startUploads = () => {
    setUploadError(undefined);
    setHeld(false);
  };
  // Nothing to add leaves the last error alone.
  const addImages = async (editor: Editor, files: File[]) => {
    if (!uploads || files.length === 0) {
      return;
    }
    setUploading((n) => n + files.length);
    // A few at once, each starting as the one that many before it is done; into the text in their own order.
    const going: ReturnType<typeof uploadImage>[] = [];
    for (const [i, file] of files.entries()) {
      // A request that fails outright (offline) is an error too, so the count goes back down.
      going.push(Promise.resolve(going[i - PICTURES_TOGETHER]).then(() => uploadImage(trpc, uploads.projectSlug, file)).catch((): UploadFailure => ({ error: "", reason: "failed" })));
    }
    for (const [i, file] of files.entries()) {
      const result = await going[i]!;
      setUploading((n) => n - 1);
      if ("error" in result) {
        failed(result, file);
      } else {
        learn(result.urls);
        editor.chain().focus().setImage(result).run();
      }
    }
  };
  const addFiles = async (editor: Editor, files: File[]) => {
    if (!uploads || files.length === 0) {
      return;
    }
    for (const file of files) {
      setUploading((n) => n + 1);
      setAttaching((n) => n + 1);
      const result = await uploadFile(trpc, uploads.projectSlug, file).catch((): UploadFailure => ({ error: "", reason: "failed" }));
      setUploading((n) => n - 1);
      setAttaching((n) => n - 1);
      if ("error" in result) {
        failed(result, file);
      } else if (result.src) {
        // A video: played where it's added.
        learn({ [videoKey(result.mediaId)]: result.src });
        editor.chain().focus().setVideo({ provider: "upload", id: result.mediaId }).run();
      } else {
        editor.chain().focus().setFile(result).run();
      }
    }
  };
  // Paste and drop handlers are set up with the editor, before `editor` below has a value.
  const editorRef = useRef<Editor | null>(null);

  // "Edit with AI": the image picked (where it was, as it was). Its dialog starts afresh for each image, with the page's
  // tries (pageTries): one list for every image here, so a try is never lost to which image it was made for.
  const [, redraw] = useState(0);
  useEffect(() => {
    const listener = () => redraw((n) => n + 1);
    pageListeners.add(listener);
    return () => {
      pageListeners.delete(listener);
    };
  }, []);
  // By project, not page: a new entry's first save moves it to its own address, with its tries.
  const pageKey = uploads?.projectSlug ?? "";
  const keptTries = (editedId: string): KeptTries => {
    const now = (): PageTries => pageTries.get(pageKey) ?? { tries: [], generating: [], errors: {} };
    const set = (next: PageTries) => {
      pageTries.set(pageKey, next);
      pageListeners.forEach((listener) => listener());
    };
    // The image this one came from (a try placed in the text is its source's), so its own tries are told from others.
    const root = now().tries.find((each) => each.id === editedId)?.root ?? editedId;
    return {
      ...now(),
      root,
      generating: now().generating.includes(root),
      error: now().errors[root] ?? null,
      add: (made) => set({ ...now(), tries: [...now().tries, { ...made, root }] }),
      setGenerating: (on) => set({ ...now(), generating: on ? [...now().generating, root] : now().generating.filter((each) => each !== root) }),
      setError: (message) => {
        const { [root]: _was, ...others } = now().errors;
        set({ ...now(), errors: message === null ? others : { ...others, [root]: message } });
      },
    };
  };
  const [edited, setEdited] = useState<{ pos: number; image: { id: string; url: string; width: number; height: number } } | null>(null);
  const [editingImage, setEditingImage] = useState(false);
  // One of the project's finished uploads, shown here (one its own or another project's, never signed for it, isn't).
  const editable = (attrs: Record<string, unknown>) => {
    const { mediaId, w, h } = attrs;
    const url = isMediaId(mediaId) && isPixelSize(w) && isPixelSize(h) && mediaUrls.get(imageKey(mediaId, editorWidth(w)));
    return url ? { id: mediaId as string, url, width: w as number, height: h as number } : null;
  };
  const editImage =
    uploads && imageEditing
      ? {
          paused: imageEditing.paused,
          can: (attrs: Record<string, unknown>) => editable(attrs) !== null,
          run: () => {
            const image = editor && editable(editor.getAttributes("image"));
            if (editor && image) {
              editedPos.current = editor.state.selection.from;
              editedId.current = image.id;
              setEdited({ pos: editor.state.selection.from, image });
              setEditingImage(true);
            }
          },
        }
      : undefined;
  // Where the edited image is now: moved with every change to the text (none once it's deleted), so a copy of it that
  // slid into its old place is never taken for it.
  const editedPos = useRef(-1);
  const editedId = useRef("");
  /** The made image in the edited one's place (its alt text, size and alignment kept), or after it: one step to undo. */
  const placeImage = (made: GeneratedImage, replace: boolean) => {
    if (!editor || !edited) {
      return;
    }
    learn(made.urls);
    const { doc } = editor.state;
    const isEdited = (node: ProseMirrorNode | null | undefined) => node?.type.name === "image" && node.attrs.mediaId === edited.image.id;
    // Where it is now (followImage); lost (deleted, or cut and pasted back), nothing is guessed at, as another copy of it
    // may be there: the dialog stays, its tries kept, to pick the image again.
    const tracked = editedPos.current >= 0 && editedPos.current < doc.content.size && isEdited(doc.nodeAt(editedPos.current));
    const pos = tracked ? editedPos.current : -1;
    if (pos < 0) {
      toast.error("The image isn't in the text any more: pick an image to use this one.");
      return;
    }
    const node = pos >= 0 ? doc.nodeAt(pos) : null;
    if (node) {
      const image = { mediaId: made.id, w: made.width, h: made.height };
      const at = replace ? pos : pos + node.nodeSize;
      editor
        .chain()
        .command(({ tr }) => {
          if (replace) {
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...image });
          } else {
            tr.insert(at, node.type.create({ ...image, width: node.attrs.width, align: node.attrs.align }));
          }
          return true;
        })
        .setNodeSelection(at)
        .run();
    }
    setEditingImage(false);
  };
  // The editor reads its attributes on every update; the effect below keeps the error state current.
  const aria = useRef<Record<string, string>>({});

  // The / menu's keys (arrows, Enter, Escape) while it's open.
  const menuKeys = useRef<((event: KeyboardEvent) => boolean) | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const attachInput = useRef<HTMLInputElement>(null);
  // The / menu and the selection bar go right after the text, so Tab from the text reaches the bar's buttons.
  const menus = useRef<HTMLDivElement>(null);
  const menusHost = useCallback(() => menus.current ?? document.body, []);

  const imagesFrom = (list: FileList | undefined | null) =>
    canUpload ? [...(list ?? [])].filter((file) => file.type.startsWith("image/")) : [];
  /** Pasted or dropped files that aren't images, attached where files can be. */
  const attachmentsFrom = (list: FileList | undefined | null) =>
    canAttach ? [...(list ?? [])].filter((file) => !file.type.startsWith("image/")) : [];
  /** Uploads what was pasted or dropped: images as images, other files as attachments. Whether there was any. */
  const addPasted = (list: FileList | undefined | null) => {
    const images = imagesFrom(list);
    const files = attachmentsFrom(list);
    const editor = editorRef.current;
    if (!editor || images.length + files.length === 0) {
      return false;
    }
    startUploads();
    void addImages(editor, images).then(() => addFiles(editor, files));
    return true;
  };

  // The placeholder as its props say it now, recorded by "placeholderNow" (the editor's extensions are made once).
  const [hint] = useState(() => ({ text: placeholder ?? "" }));
  // Each new document, recorded before the placeholder builds its hints for it (they're built as the state is made).
  const [drawn] = useState<{ doc: ProseMirrorNode | null }>(() => ({ doc: null }));
  const editor = useEditor({
    extensions: [
      ...extensions(profile, { mediaUrl: (key) => mediaUrls.get(key) }).map((extension) =>
        extension === TableOfContents ? EditorTableOfContents : extension,
      ),
      Extension.create({
        name: "drawnDoc",
        // Ahead of the placeholder's plugin, whose state is made after this one's.
        priority: 1000,
        addProseMirrorPlugins: () => [
          new Plugin({
            state: {
              init: (_, state) => {
                drawn.doc = state.doc;
              },
              apply: (tr) => {
                drawn.doc = tr.doc;
              },
            },
          }),
        ],
      }),
      // Lines a draft left to fill in, highlighted where publishing would refuse them.
      ...(profile === "changelog" || profile === "article"
        ? [Extension.create({ name: "fillIns", addProseMirrorPlugins: () => [fillInsPlugin(profile === "changelog" ? "any" : "screenshot")] })]
        : []),
      // A new placeholder, sent in a transaction (a reply box names whose Reply opened it).
      Extension.create({
        name: "placeholderNow",
        priority: 1000,
        addProseMirrorPlugins: () => [
          new Plugin({
            key: PLACEHOLDER_NOW,
            state: {
              init: () => null,
              apply: (tr) => {
                const next = tr.getMeta(PLACEHOLDER_NOW) as string | undefined;
                if (next !== undefined) {
                  hint.text = next;
                }
                return null;
              },
            },
          }),
        ],
      }),
      Placeholder.configure({
        // Inside blocks too, for a step's title and body; not in lists or tables (no hint there).
        includeChildren: true,
        // Bare, the line being written says how to add blocks once there's some text.
        // A new collapsible block reads as empty (in a quote or list, or as all there is): its summary has a hint of its own.
        placeholder: ({ editor, node, pos }) => {
          if (holdsDetails(node)) {
            return "";
          }
          if (node.type.name === "detailsSummary") {
            return "Summary";
          }
          if (editor.isEmpty || !bare) {
            return editor.isEmpty ? hint.text : "";
          }
          // Only lines get hints, not the blocks holding them (a new, empty steps block).
          if (!node.isTextblock) {
            return "";
          }
          if (node.type.name === "stepTitle") {
            return "Step title";
          }
          // In the document the hints are for (see `drawn`): the editor's own state is still the one before the edit.
          const doc = drawn.doc ?? editor.state.doc;
          const parent = pos <= doc.content.size ? doc.resolve(pos).parent.type.name : "doc";
          if (parent === "step") {
            return canUpload ? STEP_HINT : STEP_HINT_NO_IMAGES;
          }
          return parent !== "doc" ? "" : node.type.name === "heading" ? "Heading" : profile === "post" ? t("slashHintPost") : SLASH_HINTS[profile];
        },
      }),
    ],
    content: initial,
    immediatelyRender: false,
    editorProps: {
      attributes: () => ({
        role: "textbox",
        "aria-multiline": "true",
        ...(label && { "aria-label": label }),
        ...(labelledBy && { "aria-labelledby": labelledBy }),
        ...(lang && { lang }),
        ...aria.current,
        class: cn(
          "rich-text outline-none",
          // An article or changelog entry is written as it reads: the reading style (article-text), its grey included. The
          // comment box writes as comments read (compact-text), but at 16px on a touch screen, where iOS zooms in on focus
          // under it.
          bare ? cn("min-h-32", textClassName ?? (profile === "article" || profile === "changelog" ? "article-text" : "text-base")) : "compact-text min-h-20 px-2.5 py-2 pointer-coarse:text-base",
        ),
      }),
      handleKeyDown: (_view, event) => {
        if (menuKeys.current?.(event)) {
          return true;
        }
        // With no toolbar, links are a shortcut away too (not over text it can't read).
        if (bare && !unreadableRef.current && event.key === "k" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
          setPrompt("link");
          return true;
        }
        return false;
      },
      handlePaste: (_view, event) => addPasted(event.clipboardData?.files),
      handleDrop: (_view, event) => {
        if (!addPasted(event.dataTransfer?.files)) {
          return false;
        }
        event.preventDefault();
        return true;
      },
    },
    onCreate: ({ editor }) => {
      // Text with something this editor doesn't know: shown as far as it can be, read-only, and never sent.
      if (initial && !readableBy(editor.schema, initial)) {
        unreadableRef.current = true;
        setUnreadable(true);
        editor.commands.setContent(readablePart(editor.schema, initial) ?? "", { emitUpdate: false });
        editor.setEditable(false);
      }
      onReadable?.(!unreadableRef.current);
      editorRef.current = editor;
      if (outerRef) {
        outerRef.current = editor;
      }
      onCreate?.(editor, readWith(editor));
    },
    onTransaction: ({ transaction }) => {
      if (editedPos.current >= 0) {
        editedPos.current = followImage(transaction, editedPos.current, editedId.current);
      }
    },
    onUpdate: ({ editor, transaction }) => {
      // What it was given stays what it sends.
      if (unreadableRef.current) {
        return;
      }
      const doc = editor.getJSON();
      setValue(isEmptyDoc(doc) ? "" : JSON.stringify(doc));
      // Not a change someone made where only plugins changed the text: the empty paragraph StarterKit's TrailingNode
      // adds after a text ending in a list, on the editor's first transaction (an entry of pull requests' lines would
      // read as edited before anyone typed).
      if (transaction.docChanged) {
        onChange?.(editor, readWith(editor));
      }
    },
  });

  // Ask AI: its plugin shows the text being edited and the AI's version, never part of the document.
  const asking = useAskAi(editor, askAi);
  const canAsk = !!askAi;
  useEffect(() => {
    if (!editor || !canAsk) return;
    editor.registerPlugin(asking.plugin());
    return () => {
      if (!editor.isDestroyed) editor.unregisterPlugin(ASK_AI);
    };
    // Once per editor: the plugin reads the hook's current actions when its buttons are pressed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, canAsk]);

  // A header's Ask AI opens it on the whole text.
  useEffect(() => {
    askAi?.opener?.(askAi.paused ? null : () => asking.open(true));
  });

  // Checked sentences are decorations, independent of the document being saved.
  useEffect(() => {
    if (!editor || !findings?.length) return;
    const plugin = verificationPlugin(findings);
    editor.registerPlugin(plugin);
    return () => { editor.unregisterPlugin("verificationHighlights"); };
  }, [editor, findings]);

  // A new placeholder in an open editor: drawn again.
  useEffect(() => {
    if (editor && !editor.isDestroyed && hint.text !== (placeholder ?? "")) {
      // The selection set again: Placeholder draws its hints anew only when the document or the selection changes.
      const { tr } = editor.state;
      editor.view.dispatch(tr.setSelection(editor.state.selection).setMeta(PLACEHOLDER_NOW, placeholder ?? "").setMeta("addToHistory", false));
    }
  }, [editor, hint, placeholder]);

  useEffect(() => {
    const description = [unreadable && unreadableNote, !unreadable && invalid && describedBy, hintId].filter(Boolean).join(" ");
    aria.current = {
      // Locked, and why: read with the text box, not only as the page loads. Still in the Tab order (read-only, like
      // a readonly input), so it can be reached and read.
      ...(unreadable ? { "aria-readonly": "true", tabindex: "0" } : invalid && { "aria-invalid": "true" }),
      // Locked for a moment (a save in flight): still in the Tab order, and the keyboard stays where it was.
      ...(readOnly && !unreadable && { "aria-readonly": "true", tabindex: "0" }),
      ...(description && { "aria-describedby": description }),
    };
    if (editor && !editor.isDestroyed) {
      if (!unreadableRef.current) {
        editor.setEditable(!readOnly);
      }
      editor.view.dispatch(editor.state.tr);
    }
  }, [editor, invalid, describedBy, hintId, unreadable, unreadableNote, readOnly]);

  // While an image uploads, its form doesn't submit (it would save without the image). Stopped
  // on the form itself, before React's handler for the form's action or onSubmit sees the event.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const form = root.current?.closest("form");
    if (!form || (uploading === 0 && !unreadable)) {
      return;
    }
    const hold = (event: SubmitEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setHeld(true);
      // Saving is paused: say why where it's seen, wherever Save was pressed (the top bar, the foot of a long text).
      // Focus too, so a screen reader reads it again (a press of Save otherwise says nothing).
      if (unreadable) {
        const note = document.getElementById(unreadableNote);
        note?.scrollIntoView({ block: "center" });
        note?.focus();
      }
    };
    form.addEventListener("submit", hold);
    return () => form.removeEventListener("submit", hold);
  }, [uploading, unreadable, unreadableNote]);

  // Images are files too: with any attachment among the uploads, they're all "files".
  const noun = attaching > 0 ? "file" : "image";
  return (
    <div ref={root} className="flex w-full flex-col gap-1">
      {/* Above the text, where Save's top bar is: a held save scrolls it into view too. */}
      {unreadable && (
        <p id={unreadableNote} role="alert" tabIndex={-1} className="text-sm text-destructive outline-none">
          {t("unreadable")}
        </p>
      )}
      <div
        className={cn(
          !bare &&
            "w-full rounded-lg border border-input transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30",
          !bare && invalid && "border-destructive ring-3 ring-destructive/20",
        )}
      >
        {/* Not over text it can't read: its commands would change what's shown (none of it is sent). */}
        {editor && !bare && !unreadable && <Toolbar editor={editor} onPrompt={setPrompt} onImage={canUpload ? () => fileInput.current?.click() : undefined} editImage={editImage} className="border-b px-1 py-1" />}
        {editor && toolbarHost && createPortal(<>
          {!unreadable && <Toolbar editor={editor} onPrompt={setPrompt} onImage={canUpload ? () => fileInput.current?.click() : undefined} editImage={editImage} expanded />}
          {toolbarEnd}
        </>, toolbarHost)}
        <EditorContent editor={editor} />
        {editor && bare && !unreadable && (
          <>
            <div ref={menus} />
            <SelectionBar
              editor={editor}
              onPrompt={setPrompt}
              editImage={editImage}
              askAi={askAi ? { paused: askAi.paused, run: () => asking.open() } : undefined}
              host={menusHost}
              label={toolbarId ? "Text selection" : t("formatting")}
            />
            <SlashMenu
              editor={editor}
              host={menusHost}
              keysRef={menuKeys}
              profile={profile}
              onPrompt={setPrompt}
              onImage={canUpload ? () => fileInput.current?.click() : undefined}
              onFile={canAttach ? () => attachInput.current?.click() : undefined}
            />
          </>
        )}
        {canUpload && editor && (
          <input
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            multiple
            hidden
            onChange={(event) => {
              startUploads();
              void addImages(editor, [...(event.target.files ?? [])]);
              event.target.value = "";
            }}
          />
        )}
        {canAttach && editor && (
          <input
            ref={attachInput}
            type="file"
            accept={FILE_ACCEPT}
            multiple
            hidden
            aria-label="Files to attach"
            onChange={(event) => {
              startUploads();
              void addFiles(editor, [...(event.target.files ?? [])]);
              event.target.value = "";
            }}
          />
        )}
        <input type="hidden" name={name} value={value} />
        {editor && <EditorDialog editor={editor} kind={prompt} onClose={() => setPrompt(null)} />}
        {asking.dialog}
        {editor && uploads && imageEditing && edited && (
          <ImageGenerator
            key={edited.image.id}
            kept={keptTries(edited.image.id)}
            projectSlug={uploads.projectSlug}
            open={editingImage}
            onOpenChange={setEditingImage}
            title="Edit image"
            subtitle={imageEditing.title?.trim() ? `In “${imageEditing.title.trim()}”` : undefined}
            editing={edited.image}
            defaultSize={{ label: "Same as original", ...generatable(edited.image) }}
            logo={imageEditing.logo}
            credits={imageEditing.credits}
            useLabel="Replace image"
            onUse={(made) => placeImage(made, true)}
            alsoUse={{ label: "Insert as new", onUse: (made) => placeImage(made, false) }}
            // Back to the text, the image (or the new one) picked.
            finalFocus={() => {
              editor.commands.focus();
              return false;
            }}
          />
        )}
      </div>
      {uploading > 0 &&
        (held ? (
          <p role="alert" className="text-sm text-destructive">
            {t(noun === "file" ? "waitFiles" : "waitImages", { count: uploading })}
          </p>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {t(noun === "file" ? "uploadingFiles" : "uploadingImages", { count: uploading })}
          </p>
        ))}
      {uploadError && (
        // The server's own words stay English (L5); the editor's own failure is in the page's language.
        <p role="alert" lang={uploadError.ours ? undefined : "en"} className="text-sm text-destructive">
          {uploadError.text}
        </p>
      )}
    </div>
  );
}

const SIZE_LABELS = { "25": "small", "50": "medium", "75": "large", "100": "fullWidth" } as const satisfies Record<(typeof IMAGE_SIZES)[number], string>;
const ALIGN_LABELS = { left: "alignLeft", center: "alignCenter", right: "alignRight" } as const satisfies Record<(typeof IMAGE_ALIGNMENTS)[number], string>;
const ALIGN_ICONS: Record<(typeof IMAGE_ALIGNMENTS)[number], LucideIcon> = {
  left: AlignLeftIcon,
  center: AlignCenterIcon,
  right: AlignRightIcon,
};

/** An image's size as one AI can make: its own, or (a side under 64 or over 2,400 pixels) scaled into range, its shape kept as far as it can be. */
export function generatable({ width, height }: { width: number; height: number }) {
  const up = Math.max(1, MIN_GENERATED_SIDE / Math.min(width, height));
  const down = Math.min(1, MAX_IMAGE_SIZE / (Math.max(width, height) * up));
  const side = (n: number) => Math.min(MAX_IMAGE_SIZE, Math.max(MIN_GENERATED_SIDE, Math.round(n * up * down)));
  return { width: side(width), height: side(height) };
}

/** Whether a block is or holds a collapsible block. */
function holdsDetails(node: ProseMirrorNode): boolean {
  let found = node.type.name === "details";
  node.descendants((child) => {
    found ||= child.type.name === "details";
    return !found;
  });
  return found;
}

/** What the / menu offers in each profile; the empty line being written says so (bare editors). */
const SLASH_HINTS: Record<Profile, string> = {
  comment: "",
  // (In the page's language: the `editor` messages' slashHintPost.)
  post: "Type / for lists, images and more",
  changelog: "Type / for headings, lists, images and more",
  article: "Type / for headings, lists, tables and more",
};

/** In a step's body, the / menu has only the blocks a step holds (see Step in @tuti/content). */
const STEP_HINT = "Type / for lists, code and images";
/** Without uploads (no media storage set up), there's no Image in the menu. */
const STEP_HINT_NO_IMAGES = "Type / for lists and code";
const STEP_BLOCKS = new Set(["Bulleted list", "Numbered list", "Code block", "Code tabs", "Image", "Video", "Upload video", "File"]);

/** `name`: what it's known by (STEP_BLOCKS); `label`: what the menu says, in the page's language where a post or comment shows it. */
type Block = { name: string; label: string; icon: LucideIcon; run: () => void };
type EditorWords = ReturnType<typeof useTranslations<"editor">>;

/** The blocks a profile has, for the / menu. */
function blocks(editor: Editor, profile: Profile, t: EditorWords, onPrompt: (kind: Prompt) => void, onImage?: () => void, onFile?: () => void): Block[] {
  if (profile === "comment") {
    return [];
  }
  const chain = () => editor.chain().focus();
  const long = profile === "changelog" || profile === "article";
  // A collapsible block's body takes no headings or collapsible blocks of its own.
  const inDetails = editor.isActive("details");
  const all: Omit<Block, "name">[] = [
    ...(long && !inDetails
      ? [
          { label: "Heading", icon: Heading2Icon, run: () => chain().setHeading({ level: 2 }).run() },
          { label: "Subheading", icon: Heading3Icon, run: () => chain().setHeading({ level: 3 }).run() },
        ]
      : []),
    { label: "Bulleted list", icon: ListIcon, run: () => chain().toggleBulletList().run() },
    { label: "Numbered list", icon: ListOrderedIcon, run: () => chain().toggleOrderedList().run() },
    ...(long ? [{ label: "Quote", icon: QuoteIcon, run: () => chain().toggleBlockquote().run() }] : []),
    { label: "Code block", icon: SquareCodeIcon, run: () => chain().toggleCodeBlock().run() },
    ...(profile === "article"
      ? [
          { label: "Table", icon: TableIcon, run: () => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
          { label: "Code tabs", icon: AppWindowIcon, run: () => insertCodeTabs(editor) },
        ]
      : []),
    ...(profile === "article" && !inDetails ? [{ label: "Steps", icon: FootprintsIcon, run: () => chain().setSteps().run() }] : []),
    // A summary line that opens to show more (FAQs); the cursor starts in the summary.
    ...(profile === "article" && !inDetails ? [{ label: "Collapsible", icon: ListCollapseIcon, run: () => chain().setDetails().run() }] : []),
    // Only on a top-level line, beside the headings it lists (parseDoc refuses it in a list, quote or table).
    ...(profile === "article" && editor.state.selection.$from.depth === 1
      ? [{ label: "Table of contents", icon: TableOfContentsIcon, run: () => chain().insertContent({ type: TableOfContents.name }).run() }]
      : []),
    ...(long ? [{ label: "Divider", icon: MinusIcon, run: () => chain().setHorizontalRule().run() }] : []),
    ...(onImage ? [{ label: "Image", icon: ImageIcon, run: onImage }] : []),
    { label: "Video", icon: VideoIcon, run: () => onPrompt("video") },
    // The file picker, which takes videos too (MP4, WebM, MOV): they're played in place.
    ...(onFile ? [{ label: "Upload video", icon: VideoIcon, run: onFile }] : []),
    ...(onFile ? [{ label: "File", icon: PaperclipIcon, run: onFile }] : []),
  ];
  // The ones a post shows, in the page's language.
  const words: Record<string, string> = { "Bulleted list": t("bulletedList"), "Numbered list": t("numberedList"), "Code block": t("codeBlock"), Image: t("image"), Video: t("video") };
  const named = all.map((block) => ({ ...block, name: block.label, label: words[block.label] ?? block.label }));
  return editor.isActive("step") ? named.filter((block) => STEP_BLOCKS.has(block.name)) : named;
}

/** Code tabs (articles): two to start with, the cursor in the first. */
function insertCodeTabs(editor: Editor) {
  const tab = (n: number) => ({ type: "codeBlock", attrs: { filename: `Tab ${n}` } });
  editor.chain().focus().insertContent({ type: "codeTabs", content: [tab(1), tab(2)] }).run();
  // It leaves the cursor in the last tab.
  const { $from } = editor.state.selection;
  if ($from.depth >= 2 && $from.node(-1).type.name === "codeTabs") {
    editor.commands.setTextSelection($from.start(-1) + 1);
  }
}

/** The code tab the cursor is in: its position in the document and the group's. */
function codeTab(editor: Editor) {
  const { $from } = editor.state.selection;
  return $from.depth >= 2 && $from.parent.type.name === "codeBlock" && $from.node(-1).type.name === "codeTabs" ? $from : null;
}

/** A tab after the one the cursor is in, the cursor in it. */
function addCodeTab(editor: Editor) {
  const $tab = codeTab(editor);
  if (!$tab || $tab.node(-1).childCount >= MAX_CODE_TABS) {
    return;
  }
  const at = $tab.after();
  editor
    .chain()
    .focus()
    .command(markTabsEdit)
    .insertContentAt(at, { type: "codeBlock", attrs: { filename: newTabLabel($tab.node(-1).content.content.map((tab) => tab.attrs.filename as unknown)) } })
    .setTextSelection(at + 1)
    .run();
}

/** Lets an edit of the tabs themselves through CodeTabs' guard. */
const markTabsEdit = ({ tr }: { tr: Transaction }) => {
  tr.setMeta(CODE_TABS_EDIT, true);
  return true;
};

/** Removes the tab the cursor is in; with one left, it's a code block of its own (with its file name). */
function removeCodeTab(editor: Editor) {
  const $tab = codeTab(editor);
  if (!$tab) {
    return;
  }
  const group = $tab.node(-1);
  if (group.childCount > 2) {
    editor.chain().focus().command(markTabsEdit).deleteRange({ from: $tab.before(), to: $tab.after() }).run();
  } else {
    const other = group.child($tab.index(-1) === 0 ? 1 : 0);
    editor
      .chain()
      .focus()
      .command(markTabsEdit)
      .insertContentAt({ from: $tab.before(-1), to: $tab.after(-1) }, other.toJSON())
      .setTextSelection($tab.before(-1) + 1)
      .run();
  }
}

/** Articles' code blocks have a file name (and code tabs). */
const namedCode = (editor: Editor) => !!editor.schema.nodes.codeTabs && editor.isActive("codeBlock");

/** What's typed after a / that starts the line being written (the cursor at its end), or null. */
function slashQuery(editor: Editor): string | null {
  const { empty, $from } = editor.state.selection;
  if (!empty || $from.parent.type.name !== "paragraph" || $from.parentOffset !== $from.parent.content.size) {
    return null;
  }
  return /^\/([\p{L} ]{0,20})$/u.exec($from.parent.textContent)?.[1]?.trim().toLowerCase() ?? null;
}

// Fixed, so a card around the editor (overflow hidden) doesn't cut them off.
const SLASH_MENU = { strategy: "fixed", placement: "bottom-start", offset: 6, flip: true, shift: { padding: 8 } } as const;
const SELECTION_BAR = { strategy: "fixed", placement: "top", offset: 8, flip: true, shift: { padding: 8 } } as const;
const showSlashMenu = ({ editor }: { editor: Editor }) => editor.isEditable && slashQuery(editor) !== null;
// Selected text or an image, or the cursor in a table (for its rows and columns) or an article's code block (its file
// name, tabs); a file has nothing to format.
const showSelectionBar = ({ editor }: { editor: Editor }) =>
  editor.isEditable && (!editor.state.selection.empty || editor.isActive("table") || namedCode(editor)) && !editor.isActive("file");

/** Typing / at the start of a line lists the blocks; typing more filters them. Arrows and Enter pick one, Escape closes it. */
function SlashMenu({
  editor,
  host,
  keysRef,
  profile,
  onPrompt,
  onImage,
  onFile,
}: {
  editor: Editor;
  host: () => HTMLElement;
  keysRef: React.RefObject<((event: KeyboardEvent) => boolean) | null>;
  profile: Profile;
  onPrompt: (kind: Prompt) => void;
  onImage?: () => void;
  /** Attach a file (articles). */
  onFile?: () => void;
}) {
  const t = useTranslations("editor");
  const query = useEditorState({ editor, selector: ({ editor }) => slashQuery(editor) });
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  // A new query starts at the top; leaving the / line forgets an Escape.
  const [seen, setSeen] = useState(query);
  if (query !== seen) {
    setSeen(query);
    setActive(0);
    if (query === null) {
      setDismissed(false);
    }
  }
  const matches = query === null || dismissed ? [] : blocks(editor, profile, t, onPrompt, onImage, onFile).filter((block) => block.label.toLowerCase().includes(query));
  const current = Math.min(active, matches.length - 1);

  const choose = (block: Block) => {
    const { $from } = editor.state.selection;
    editor.chain().focus().deleteRange({ from: $from.start(), to: $from.pos }).run();
    block.run();
  };

  useEffect(() => {
    if (matches.length === 0) {
      return;
    }
    keysRef.current = (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        setActive((current + (event.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
      } else if (event.key === "Enter" || event.key === "Tab") {
        choose(matches[current]!);
      } else if (event.key === "Escape") {
        setDismissed(true);
      } else {
        return false;
      }
      return true;
    };
    return () => {
      keysRef.current = null;
    };
  });

  return (
    <BubbleMenu editor={editor} pluginKey="slashMenu" shouldShow={showSlashMenu} appendTo={host} options={SLASH_MENU} className="z-50">
      {matches.length > 0 && (
        <div
          role="listbox"
          aria-label={t("blocks")}
          className="flex max-h-72 w-56 flex-col overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10"
        >
          {matches.map((block, index) => (
            <div
              key={block.name}
              role="option"
              aria-selected={index === current}
              className="flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm aria-selected:bg-accent aria-selected:text-accent-foreground [&_svg]:size-4 [&_svg]:text-muted-foreground"
              // Keep focus (and the line) in the text.
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => setActive(index)}
              onClick={() => choose(block)}
            >
              <block.icon />
              {block.label}
            </div>
          ))}
        </div>
      )}
    </BubbleMenu>
  );
}

/** Formatting over selected text, and an image's, a table's or a code block's controls while one is picked. */
function SelectionBar({
  editor,
  onPrompt,
  editImage,
  askAi,
  host,
  label,
}: {
  label: string;
  editor: Editor;
  onPrompt: (kind: Prompt) => void;
  editImage?: EditImage;
  askAi?: AskAi;
  host: () => HTMLElement;
}) {
  // In a table or code with nothing selected, the bar sits above it rather than over the line being written.
  const table = useCallback(() => {
    const { selection } = editor.state;
    const { $from } = selection;
    for (let depth = $from.depth; depth > 0 && selection.empty; depth--) {
      const name = $from.node(depth).type.name;
      if (name === "table" || name === "codeTabs" || (name === "codeBlock" && namedCode(editor) && !codeTab(editor))) {
        const dom = editor.view.nodeDOM($from.before(depth));
        return dom instanceof HTMLElement ? dom : null;
      }
    }
    return null;
  }, [editor]);
  // Tab from the text goes straight to the buttons: the plugin makes their wrapper focusable as it starts (before this runs).
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (bar.current) {
      bar.current.tabIndex = -1;
    }
  });
  return (
    <BubbleMenu
      editor={editor}
      pluginKey="selectionBar"
      shouldShow={showSelectionBar}
      getReferencedVirtualElement={table}
      appendTo={host}
      options={SELECTION_BAR}
      className="z-50"
      ref={bar}
    >
      <Toolbar
        label={label}
        editor={editor}
        onPrompt={onPrompt}
        editImage={editImage}
        askAi={askAi}
        className="rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10"
      />
    </BubbleMenu>
  );
}

/** "Edit with AI" on a picked image: whether it can be (one of the project's finished uploads), and opening its dialog. */
type EditImage = { paused: boolean; can: (attrs: Record<string, unknown>) => boolean; run: () => void };

/** Ask AI on the selected text: whether the project is out of credits, and opening its dialog. */
type AskAi = { paused: boolean; run: () => void };

/** `onImage`: picks images to upload (with uploads set up). `askAi`: on selected text (the selection bar). */
function Toolbar({
  editor,
  onPrompt,
  onImage,
  editImage,
  askAi,
  className,
  expanded = false,
  label,
}: {
  label?: string;
  editor: Editor;
  onPrompt: (kind: Prompt) => void;
  onImage?: () => void;
  editImage?: EditImage;
  askAi?: AskAi;
  className?: string;
  expanded?: boolean;
}) {
  const active = useEditorState({
    editor,
    selector: ({ editor }) => ({
      heading: editor.isActive("heading", { level: 2 }) ? "h2" : editor.isActive("heading", { level: 3 }) ? "h3" : "text",
      bulletList: editor.isActive("bulletList"),
      orderedList: editor.isActive("orderedList"),
      blockquote: editor.isActive("blockquote"),
      bold: editor.isActive("bold"),
      italic: editor.isActive("italic"),
      code: editor.isActive("code"),
      link: editor.isActive("link"),
      image: editor.isActive("image") ? (editor.getAttributes("image") as { width: string; align: string; mediaId: unknown; w: unknown; h: unknown }) : null,
      table: editor.isActive("table"),
      codeBlock: namedCode(editor) ? { tabs: codeTab(editor)?.node(-1).childCount ?? 0 } : null,
      // Some text selected, not only a block picked (an image, a divider).
      text: !editor.state.selection.empty && editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to).trim() !== "",
    }),
  });
  const chain = () => editor.chain().focus();
  const inserted = useRef(false);
  const t = useTranslations("editor");

  return (
    <div role="toolbar" aria-label={label ?? t("formatting")} className={cn("flex flex-wrap items-center gap-0.5", className)}>
      {!active.image && !active.codeBlock && (
        <>
          {expanded && <>
            <Select items={[{ value: "text", label: "Text" }, { value: "h2", label: "Heading" }, { value: "h3", label: "Subheading" }]} value={active.heading} onValueChange={(value) => {
              if (value === "h2") chain().setHeading({ level: 2 }).run();
              else if (value === "h3") chain().setHeading({ level: 3 }).run();
              else chain().setParagraph().run();
            }}>
              <SelectTrigger size="sm" aria-label="Text style" className="h-7.5 w-auto gap-1 border-0 bg-transparent px-1 text-xs shadow-none dark:bg-transparent [&>svg]:size-3"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="text">Text</SelectItem><SelectItem value="h2">Heading</SelectItem><SelectItem value="h3">Subheading</SelectItem></SelectContent>
            </Select>
            <span className="docs-toolbar-separator w-0.25 h-4 bg-border m-[0_3px] shrink-0" />
          </>}
          <Tool icon={BoldIcon} label={t("bold")} active={active.bold} onClick={() => chain().toggleBold().run()} />
          <Tool icon={ItalicIcon} label={t("italic")} active={active.italic} onClick={() => chain().toggleItalic().run()} />
          <Tool icon={CodeIcon} label={t("code")} active={active.code} onClick={() => chain().toggleCode().run()} />
          <Tool
            icon={LinkIcon}
            label={active.link ? t("removeLink") : t("link")}
            active={active.link}
            onClick={() => (active.link ? chain().extendMarkRange("link").unsetLink().run() : onPrompt("link"))}
          />
          {expanded && <>
            <span className="docs-toolbar-separator w-0.25 h-4 bg-border m-[0_3px] shrink-0" />
            <Tool icon={ListIcon} label="Bulleted list" active={active.bulletList} onClick={() => chain().toggleBulletList().run()} />
            <Tool icon={ListOrderedIcon} label="Numbered list" active={active.orderedList} onClick={() => chain().toggleOrderedList().run()} />
            <Tool icon={QuoteIcon} label="Quote" active={active.blockquote} onClick={() => chain().toggleBlockquote().run()} />
            <span className="docs-toolbar-separator w-0.25 h-4 bg-border m-[0_3px] shrink-0" />
          </>}
          {askAi && active.text && (
            <Tool
              icon={SparklesIcon}
              label="Ask AI"
              active={false}
              disabled={askAi.paused}
              reason={askAi.paused ? "This project is out of credits" : undefined}
              onClick={askAi.run}
            />
          )}
          {onImage && <Tool icon={ImageIcon} label={t("image")} active={false} onClick={onImage} />}
          {expanded && <>
            <Tool icon={TableIcon} label="Table" active={active.table} onClick={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} />
            <DropdownMenu onOpenChange={(open, details) => { inserted.current = !open && details.reason === "item-press"; }}>
              <DropdownMenuTrigger className="cursor-pointer rounded-md p-1.25 text-[13px] whitespace-nowrap">+ <span className="max-sm:sr-only">Insert</span></DropdownMenuTrigger>
              {/* After an insert the text keeps the cursor (each command focuses it); Escape goes back to the button. */}
              <DropdownMenuContent className="w-auto min-w-37.5" finalFocus={() => !inserted.current}>
                <DropdownMenuItem onClick={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}><TableIcon />Table</DropdownMenuItem>
                <DropdownMenuItem onClick={() => chain().setCodeBlock().run()}><SquareCodeIcon />Code block</DropdownMenuItem>
                <DropdownMenuItem onClick={() => chain().setHorizontalRule().run()}><MinusIcon />Divider</DropdownMenuItem>
                <DropdownMenuItem onClick={() => onPrompt("video")}><VideoIcon />Video</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>}
        </>
      )}
      {active.image && (
        <div role="group" aria-label={t("image")} className="flex flex-wrap items-center gap-0.5">
          {IMAGE_SIZES.map((size) => (
            <Button
              key={size}
              type="button"
              variant={active.image?.width === size ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={active.image?.width === size}
              aria-label={t(SIZE_LABELS[size])}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => chain().updateAttributes("image", { width: size }).run()}
            >
              {size}%
            </Button>
          ))}
          {IMAGE_ALIGNMENTS.map((align) => (
            <Tool
              key={align}
              icon={ALIGN_ICONS[align]}
              label={t(ALIGN_LABELS[align])}
              active={active.image?.align === align}
              onClick={() => chain().updateAttributes("image", { align }).run()}
            />
          ))}
          <Tool icon={TextIcon} label={t("altText")} active={false} onClick={() => onPrompt("alt")} />
          {editImage?.can(active.image) && (
            <Tool
              icon={SparklesIcon}
              label="Edit with AI"
              active={false}
              disabled={editImage.paused}
              reason={editImage.paused ? "This project is out of credits" : undefined}
              onClick={editImage.run}
            />
          )}
        </div>
      )}
      {active.codeBlock && (
        <div role="group" aria-label="Code" className="flex flex-wrap items-center gap-0.5">
          {(
            [
              [active.codeBlock.tabs ? "Rename tab" : "File name", () => onPrompt("filename")],
              ...(active.codeBlock.tabs && active.codeBlock.tabs < MAX_CODE_TABS ? [["Add tab", () => addCodeTab(editor)]] : []),
              ...(active.codeBlock.tabs ? [["Remove tab", () => removeCodeTab(editor)]] : []),
            ] as [string, () => void][]
          ).map(([label, onClick]) => (
            <Button key={label} type="button" variant="ghost" size="sm" onMouseDown={(event) => event.preventDefault()} onClick={onClick}>
              {label}
            </Button>
          ))}
        </div>
      )}
      {active.table && (
        <div role="group" aria-label="Table" className="flex flex-wrap items-center gap-0.5 border-l pl-1">
          {(
            [
              ["Add row", () => chain().addRowAfter().run()],
              ["Add column", () => chain().addColumnAfter().run()],
              ["Delete row", () => chain().deleteRow().run()],
              ["Delete column", () => chain().deleteColumn().run()],
              ["Delete table", () => chain().deleteTable().run()],
            ] as const
          ).map(([label, onClick]) => (
            <Button key={label} type="button" variant="ghost" size="sm" onMouseDown={(event) => event.preventDefault()} onClick={onClick}>
              {label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

function Tool({
  icon: Icon,
  label,
  active,
  onClick,
  disabled,
  reason,
}: {
  icon: LucideIcon;
  label: string;
  active: boolean;
  onClick: () => void;
  disabled?: boolean;
  /** Why it's off: its description, read with it, and its tooltip (shown on hover and keyboard focus). */
  reason?: string;
}) {
  const reasonId = useId();
  return (
    <>
    <IconTooltip label={reason ? `${label} · ${reason}` : label}><Button
      type="button"
      variant={active ? "secondary" : "ghost"}
      size="icon-sm"
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      focusableWhenDisabled
      aria-describedby={reason ? reasonId : undefined}
      // The button's own styles let an off button take no pointer events, so neither the press below nor the tooltip would see it.
      className={disabled && reason ? "aria-disabled:pointer-events-auto aria-disabled:active:translate-y-0" : undefined}
      // Off, a press (a tap: tooltips don't open on touch screens) says why. Seen before the button's own handler,
      // which ignores presses while it's off.
      onClickCapture={disabled && reason ? () => toast(reason) : undefined}
      // Keep focus (and the selection) in the text while clicking; keyboard users still reach it with Tab.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      <Icon />
    </Button></IconTooltip>
    {reason && (
      <span id={reasonId} className="sr-only">
        {reason}
      </span>
    )}
    </>
  );
}

/** Links get https:// when typed without a protocol, and mailto: when they're an email address. */
function normaliseHref(input: string): string {
  const value = input.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    return value;
  }
  return /^[^\s/@]+@[^\s/@]+$/.test(value) ? `mailto:${value}` : `https://${value}`;
}

/** Each prompt's dialog, in the page's language (the file name's is articles' only: the team's English). */
const dialogs = (t: EditorWords): Record<Prompt, { title: string; label: string; placeholder?: string; submit: string }> => ({
  link: { title: t("addLinkTitle"), label: t("link"), placeholder: "https://example.com", submit: t("addLink") },
  video: { title: t("embedVideoTitle"), label: t("videoLabel"), placeholder: "https://www.youtube.com/watch?v=…", submit: t("embedVideo") },
  alt: { title: t("describeImage"), label: t("altLabel"), submit: t("save") },
  filename: { title: "Name the code", label: "File name, shown above the code (in code tabs, the tab's label)", submit: t("save") },
});

function EditorDialog({ editor, kind, onClose }: { editor: Editor; kind: Prompt | null; onClose: () => void }) {
  const inputId = useId();
  const errorId = useId();
  const [error, setError] = useState<string>();
  const t = useTranslations("editor");
  const dialog = kind && dialogs(t)[kind];

  const close = () => {
    setError(undefined);
    onClose();
  };

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    // The dialog sits inside the post or comment form in React's tree: don't submit that.
    event.preventDefault();
    event.stopPropagation();
    const input = String(new FormData(event.currentTarget).get("value") ?? "");
    if (kind === "link") {
      const href = normaliseHref(input);
      if (!isSafeLink(href)) {
        setError(t("linkError"));
        return;
      }
      const chain = editor.chain().focus();
      if (editor.state.selection.empty && !editor.isActive("link")) {
        chain.insertContent({ type: "text", text: input.trim(), marks: [{ type: "link", attrs: { href } }] }).run();
      } else {
        chain.extendMarkRange("link").setLink({ href }).run();
      }
    } else if (kind === "video") {
      const video = parseVideoUrl(input);
      if (!video) {
        setError(t("videoError"));
        return;
      }
      editor.chain().focus().setVideo(video).run();
    } else if (kind === "alt") {
      editor.chain().focus().updateAttributes("image", { alt: input.trim() }).run();
    } else if (kind === "filename") {
      if (!input.trim() && codeTab(editor)) {
        setError("A tab needs a label.");
        return;
      }
      // As save checks it (after trimming), so the dialog says what's wrong rather than the save.
      if (input.trim() && !isCodeFilename(input.trim())) {
        setError(`A file name is one line of up to ${MAX_FILENAME_LENGTH} characters.`);
        return;
      }
      // Only the block at the cursor, even with a selection running into another tab.
      editor
        .chain()
        .focus()
        .setTextSelection(editor.state.selection.from)
        .command(markTabsEdit)
        .updateAttributes("codeBlock", { filename: input.trim() || null })
        .run();
    }
    close();
  };

  return (
    <Dialog open={kind !== null} onOpenChange={(open) => !open && close()}>
      {/* Back to the text, with its selection (focusing the element itself would put the cursor at the start).
          Opened from a shortcut or a menu, there's no button to go back to. */}
      <DialogContent
        finalFocus={() => {
          editor.commands.focus();
          return false;
        }}
      >
        {dialog && (
          <form onSubmit={submit} className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>{dialog.title}</DialogTitle>
            </DialogHeader>
            <Field data-invalid={error ? true : undefined}>
              <FieldLabel htmlFor={inputId}>{dialog.label}</FieldLabel>
              <Input
                id={inputId}
                name="value"
                autoComplete="off"
                placeholder={dialog.placeholder}
                defaultValue={
                  kind === "alt"
                    ? String(editor.getAttributes("image").alt ?? "")
                    : kind === "filename"
                      ? // The block it renames: the one at the selection's start.
                        String(editor.state.selection.$from.parent.attrs.filename ?? "")
                      : undefined
                }
                maxLength={kind === "alt" ? MAX_ALT_LENGTH : undefined}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
                required={kind !== "alt" && kind !== "filename"}
                autoFocus
              />
              {error && <FieldError id={errorId}>{error}</FieldError>}
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                {t("cancel")}
              </Button>
              <Button type="submit">{dialog.submit}</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
