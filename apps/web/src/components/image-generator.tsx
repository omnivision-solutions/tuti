"use client";

import type { MediaUrls } from "@tuti/content";
import { MAX_IMAGE_SIZE, UPLOAD_IMAGE_TYPES } from "@tuti/content/media";
import { cn } from "cn";
import { DownloadIcon, ImageIcon, LoaderCircleIcon, PlusIcon, SparklesIcon, XIcon } from "lucide-react";
import { TRPCClientError } from "@trpc/client";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { flushSync } from "react-dom";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { MAX_IMAGE_PROMPT, MAX_IMAGE_REFERENCES, MIN_GENERATED_SIDE } from "@/lib/image-limits";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { uploadImage } from "@/lib/upload-image";


/** A finished upload: its id and a link to show it. */
export type PickedImage = { id: string; url: string };
/** An image made in the dialog, as used: its full size (a signed link, fresh when used), and every stored size (for an editor that inserts it). */
export type GeneratedImage = PickedImage & { width: number; height: number; urls: MediaUrls };
/** A try: a lasting link to its 480px size, which doesn't expire while the dialog keeps it; `root`, the image it was made for (Edit with AI). */
export type Try = PickedImage & { width: number; height: number; root?: string };
/** Tries an owner keeps for one image (see ImageGenerator's `kept`). */
export type KeptTries = {
  tries: Try[];
  /** The image these tries are for: only tries made for it are picked and compared with it. */
  root: string;
  generating: boolean;
  /** The last try's error, said where its try would be. */
  error: string | null;
  add: (made: Try) => void;
  setGenerating: (on: boolean) => void;
  setError: (error: string | null) => void;
};
/** What an editor needs for "Edit with AI" on its images: AI credits are on, the project is out of them, its logo. */
export type ImageEditing = { credits: boolean; paused: boolean; logo: PickedImage | null };
export type ImageSize = { label: string; width: number; height: number };

const PRESETS: ImageSize[] = [
  { label: "16:9", width: 1600, height: 900 },
  { label: "1:1", width: 1200, height: 1200 },
  { label: "4:5", width: 1200, height: 1500 },
];
const CUSTOM = "Custom";

const fits = (side: number) => Number.isInteger(side) && side >= MIN_GENERATED_SIDE && side <= MAX_IMAGE_SIZE;

/** A size's shape, small, before its name. */
function RatioGlyph({ width, height }: { width?: number; height?: number }) {
  const wide = !width || !height || width >= height;
  return (
    <span aria-hidden className="flex size-4 items-center justify-center">
      <span
        className={cn("rounded-[2px] border-[1.5px] border-current", !width && "border-dashed", wide ? "w-4" : "h-4")}
        style={{ aspectRatio: width && height ? `${width} / ${height}` : "1 / 1" }}
      />
    </span>
  );
}

/**
 * "Generate image" (docs/plan.md, AI image generator): a prompt, up to 14 of the project's images to work from and a
 * size make one image with AI (images.generate); each try is kept while the dialog's owner is there, to pick one and use it
 * (shown by its lasting link; Use and Download ask for fresh signed links to the full size).
 */
export function ImageGenerator({
  projectSlug,
  open,
  onOpenChange,
  title = "Generate image",
  subtitle,
  defaultSize,
  references: initialReferences = [],
  fromHere,
  logo,
  credits,
  useLabel,
  onUse,
  alsoUse,
  editing,
  kept,
  finalFocus,
}: {
  projectSlug: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  /** What it's for, beside the title ("Cover for “…”"). */
  subtitle?: string;
  /** The first size offered, and the one picked to start ("Cover", 1200 × 630). */
  defaultSize: ImageSize;
  /** Picked to start with: an image being edited goes first. */
  references?: PickedImage[];
  /** "From this entry": the images of what it's made for. */
  fromHere?: { label: string; images: PickedImage[] };
  /** The project's brand logo, if it has one. */
  logo?: PickedImage | null;
  /** Credits are on: said beside Generate. */
  credits?: boolean;
  /** The result's main action ("Use as cover"). */
  useLabel: string;
  onUse: (image: GeneratedImage) => void;
  /** A second action on the result, beside the main one ("Insert as new"). */
  alsoUse?: { label: string; onUse: (image: GeneratedImage) => void };
  /** The image being edited ("Edit with AI"): the first reference, kept there, and shown beside each try. */
  editing?: Try;
  /**
   * The tries kept by the owner, which outlive the dialog (another image edited meanwhile): the list, whether one is
   * being made, and the two to change them. A try that lands after the dialog closed or was made again joins the list.
   */
  kept?: KeptTries;
  finalFocus?: Parameters<typeof DialogContent>[0]["finalFocus"];
}) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const id = useId();
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  // Closed while Use or Download waited for its link: neither happens then.
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  const [prompt, setPrompt] = useState("");
  const [references, setReferences] = useState(editing ? [editing, ...initialReferences.filter((each) => each.id !== editing.id)] : initialReferences);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const sizes = [defaultSize, ...PRESETS];
  const [sizeLabel, setSizeLabel] = useState(defaultSize.label);
  const [custom, setCustom] = useState({ width: String(defaultSize.width), height: String(defaultSize.height) });
  const [ownTries, setOwnTries] = useState<Try[]>([]);
  const tries = kept?.tries ?? ownTries;
  // What the live region says once a try is in (while one runs, Generating…; errors are an alert of their own).
  const [said, setSaid] = useState("");
  const [using, startUsing] = useTransition();
  const [useError, setUseError] = useState<string | null>(null);
  // Made for this image (kept: others are the page's too, made for other images).
  const ours = (each: Try | undefined) => !!each && (!kept || each.root === kept.root);
  // The try the edited image is (one placed before), or the last made for it; none when nothing was.
  const [selected, setSelected] = useState(() => {
    const placed = tries.findIndex((each) => each.id === editing?.id);
    return placed >= 0 ? placed : tries.findLastIndex(ours);
  });
  // A new try, made here or landing from before (kept): picked and said.
  const [count, setCount] = useState(tries.length);
  if (tries.length !== count) {
    setCount(tries.length);
    if (tries.length > count && ours(tries.at(-1))) {
      setSelected(tries.length - 1);
      setSaid(`Try ${tries.length} is ready`);
    }
  }
  // Kept with the tries (a try failing after the dialog was made again says so), or the dialog's own.
  const [ownError, setOwnError] = useState<string | null>(null);
  const error = kept ? kept.error : ownError;
  const setError = kept ? kept.setError : setOwnError;
  const [running, startTransition] = useTransition();
  // Kept: whether one is being made for this image, as the owner keeps it (React's pending transitions are entangled, so
  // another image's still running would hold this one too); else made here.
  const pending = kept ? kept.generating : running;

  const preset = sizes.find((size) => size.label === sizeLabel);
  const size = preset ?? { width: Number(custom.width), height: Number(custom.height) };
  const sizeOk = fits(size.width) && fits(size.height);
  // An upload still running counts: its image joins the list when it's done.
  const full = references.length + (uploading ? 1 : 0) >= MAX_IMAGE_REFERENCES;
  const shown = tries[selected];

  // The image being edited stays first: "first" is after it.
  const pinned = editing ? 1 : 0;
  const add = (image: PickedImage, first = false) =>
    setReferences((list) => {
      if (image.id === editing?.id) {
        return list;
      }
      const rest = list.filter((each) => each.id !== image.id);
      return (first ? [...rest.slice(0, pinned), image, ...rest.slice(pinned)] : [...rest, image]).slice(0, MAX_IMAGE_REFERENCES);
    });
  const upload = async (file: File | undefined) => {
    if (!file || uploading || full) {
      return;
    }
    setUploading(true);
    setUploadError(null);
    const result = await uploadImage(trpc, projectSlug, file).catch(() => ({ error: "The upload failed. Try again." }));
    setUploading(false);
    if ("error" in result) {
      setUploadError(result.error);
    } else {
      add({ id: result.mediaId, url: result.src });
    }
  };

  // Started outside the transition, so these land now, not after the try (whose list update isn't part of it).
  const generate = () => {
    setError(null);
    setUseError(null);
    setSaid("");
    kept?.setGenerating(true);
    startTransition(async () => {
      // images.generate: the image, kept as this teammate's upload; refused, why (no answer at all: couldn't reach Tuti).
      const result = await trpc.images.generate.mutate({ project: projectSlug, prompt, width: size.width, height: size.height, references: references.map((each) => each.id) }).then(
        (image) => ({ image, error: undefined, outOfCredits: false }),
        (error: unknown) => ({
          image: undefined,
          error: errorMessage(error, "Couldn't reach Tuti. Try again."),
          // Refused for credits (402): the page may not say so yet (they ran out elsewhere).
          outOfCredits: error instanceof TRPCClientError && error.data?.httpStatus === 402,
        }),
      );
      kept?.setGenerating(false);
      if (result.outOfCredits) {
        // Read again, in this transition: the project's "out of credits" banner and the editors' AI buttons say so now.
        router.refresh();
      }
      if (!result.image) {
        setSaid("");
        setError(result.error ?? "The image couldn't be made. Try again.");
        return;
      }
      // It spent credits: the page read again in this transition, so its "out of credits" banner and the editors' Ask AI
      // and Edit with AI say so once none are left (as the server action's refresh did).
      router.refresh();
      const { id: madeId, url, width, height } = result.image;
      // Picked and said as the list grows (above).
      const made = { id: madeId, url, width, height };
      if (kept) {
        kept.add(made);
      } else {
        setOwnTries((list) => [...list, made]);
      }
    });
  };
  // The full size, signed now (a try may be hours old): to use it, or to save it.
  const fresh = (image: Try, then: (status: { src: string; urls: MediaUrls; download: string }) => void) =>
    startUsing(async () => {
      setUseError(null);
      const status = await trpc.uploads.status.query({ project: projectSlug, mediaId: image.id }).catch(() => null);
      if (!openRef.current) {
        return;
      }
      if (status?.status === "READY") {
        then(status);
      } else {
        setUseError("Couldn't reach Tuti. Try again.");
      }
    });
  // Refining one that isn't a reference yet, at the limit, would drop the last reference.
  const refineFull = shown !== undefined && full && !references.some((each) => each.id === shown.id);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-4xl"
        finalFocus={finalFocus}
        // Pasted or dropped anywhere on it: a reference.
        onPaste={(event) => {
          // Text pasted into a field stays text, even with a picture of it on the clipboard too (Word, spreadsheets).
          const intoField = event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement;
          if (intoField && event.clipboardData.types.includes("text/plain")) {
            return;
          }
          const file = [...event.clipboardData.files].find((each) => each.type.startsWith("image/"));
          if (file) {
            event.preventDefault();
            void upload(file);
          }
        }}
        // Only files: text dropped into the prompt stays the browser's to drop.
        onDragOver={(event) => event.dataTransfer.types.includes("Files") && event.preventDefault()}
        onDrop={(event) => {
          if (event.dataTransfer.types.includes("Files")) {
            event.preventDefault();
            void upload(event.dataTransfer.files[0]);
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-x-2 wrap-anywhere">
            <SparklesIcon className="size-4 text-primary" aria-hidden />
            {title}
            {subtitle && <span className="font-normal text-muted-foreground">· {subtitle}</span>}
          </DialogTitle>
        </DialogHeader>
        <div className="grid gap-6 md:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-5">
            <div className="flex flex-col gap-2">
              <FieldLabel htmlFor={`${id}-prompt`}>{editing ? "What to change" : "Describe it"}</FieldLabel>
              <Textarea id={`${id}-prompt`} ref={promptRef} value={prompt} onChange={(event) => setPrompt(event.target.value)} maxLength={MAX_IMAGE_PROMPT} rows={4} />
            </div>
            <div className="flex flex-col gap-2" role="group" aria-labelledby={`${id}-references`}>
              <span id={`${id}-references`} className="text-sm font-medium">
                References
              </span>
              <ul className="flex flex-wrap gap-2" aria-label="References">
                {references.map((image, index) => (
                  <li key={image.id} className="relative size-16">
                    {/* eslint-disable-next-line @next/next/no-img-element -- from media storage, already resized */}
                    <img src={image.url} alt={`Reference ${index + 1}`} className="size-16 rounded-lg border object-cover" />
                    {index < pinned ? (
                      <Badge className="absolute inset-x-0.5 bottom-0.5 h-4 px-1 text-[10px]">Editing</Badge>
                    ) : (
                    <button
                      type="button"
                      aria-label={`Remove reference ${index + 1}`}
                      className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border bg-background text-muted-foreground hover:text-foreground"
                      onClick={(event) => {
                        // Focus goes to the next one's ×, or to the + tile after the last (the button goes with its image).
                        const item = event.currentTarget.closest("li")!;
                        const next = item.nextElementSibling?.querySelector("button") ?? addRef.current;
                        flushSync(() => setReferences((list) => list.filter((each) => each.id !== image.id)));
                        next?.focus();
                      }}
                    >
                      <XIcon className="size-3" />
                    </button>
                    )}
                  </li>
                ))}
                {uploading && (
                  <li className="flex size-16 items-center justify-center rounded-lg border" role="status" aria-label="Uploading…">
                    <LoaderCircleIcon className="size-4 animate-spin text-muted-foreground" />
                  </li>
                )}
                <li>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        // Off while one uploads or at the limit, focusable all the same: an upload started from its menu keeps focus here.
                        <Button
                          type="button"
                          variant="ghost"
                          ref={addRef}
                          aria-label="Add a reference"
                          disabled={full || uploading}
                          focusableWhenDisabled
                          className="size-16 rounded-lg border border-dashed text-muted-foreground hover:text-foreground [&_svg:not([class*='size-'])]:size-5"
                        />
                      }
                    >
                      <PlusIcon className="size-5" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-56">
                      <DropdownMenuItem onClick={() => picker.current?.click()}>Upload or paste</DropdownMenuItem>
                      {fromHere && (
                        <DropdownMenuSub>
                          <DropdownMenuSubTrigger disabled={fromHere.images.length === 0}>{fromHere.label}</DropdownMenuSubTrigger>
                          <DropdownMenuSubContent className="w-auto">
                            <div className="grid grid-cols-3 gap-1">
                              {fromHere.images.map((image, index) => (
                                <DropdownMenuItem key={image.id} className="p-1" aria-label={`Image ${index + 1}`} onClick={() => add(image)}>
                                  {/* eslint-disable-next-line @next/next/no-img-element -- from media storage, already resized */}
                                  <img src={image.url} alt="" className="size-14 rounded-md border object-cover" />
                                </DropdownMenuItem>
                              ))}
                            </div>
                          </DropdownMenuSubContent>
                        </DropdownMenuSub>
                      )}
                      {logo && <DropdownMenuItem onClick={() => add(logo)}>Your logo</DropdownMenuItem>}
                      <DropdownMenuItem disabled>
                        Media library
                        <Badge variant="secondary" className="ml-auto">
                          Soon
                        </Badge>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              </ul>
              <input
                ref={picker}
                type="file"
                tabIndex={-1}
                aria-label="Upload a reference"
                accept={UPLOAD_IMAGE_TYPES.join(",")}
                className="sr-only"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  void upload(file);
                }}
              />
              {uploadError ? <FieldError>{uploadError}</FieldError> : <p className="text-xs text-muted-foreground">Logos, screenshots or a picture whose style to match.</p>}
            </div>
            <div className="flex flex-col gap-2" role="group" aria-labelledby={`${id}-size`}>
              <div className="flex items-baseline justify-between gap-2">
                <span id={`${id}-size`} className="text-sm font-medium">
                  Size
                </span>
                {sizeOk && (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {size.width} × {size.height}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {[...sizes, { label: CUSTOM, width: 0, height: 0 }].map((each) => (
                  <Button
                    key={each.label}
                    type="button"
                    size="sm"
                    variant={sizeLabel === each.label ? "secondary" : "ghost"}
                    aria-pressed={sizeLabel === each.label}
                    className={cn(sizeLabel === each.label && "ring-1 ring-primary")}
                    onClick={() => {
                      if (each.label === CUSTOM && preset) {
                        setCustom({ width: String(preset.width), height: String(preset.height) });
                      }
                      setSizeLabel(each.label);
                    }}
                  >
                    <RatioGlyph width={each.width || undefined} height={each.height || undefined} />
                    {each.label}
                  </Button>
                ))}
              </div>
              {!preset && (
                <div className="flex items-center gap-2">
                  {(["width", "height"] as const).map((side, index) => (
                    <span key={side} className="contents">
                      {index === 1 && <span aria-hidden>×</span>}
                      <Input
                        type="number"
                        aria-label={side === "width" ? "Width" : "Height"}
                        min={MIN_GENERATED_SIDE}
                        max={MAX_IMAGE_SIZE}
                        step={1}
                        value={custom[side]}
                        aria-invalid={fits(Number(custom[side])) ? undefined : true}
                        onChange={(event) => setCustom((was) => ({ ...was, [side]: event.target.value }))}
                        className="w-24"
                      />
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="flex min-w-0 flex-col gap-3">
            {/* Always there, so screen readers hear each change: Generating…, then the try that's ready. */}
            <p role="status" className="sr-only">
              {pending ? "Generating, up to half a minute…" : said}
            </p>
            <div className={cn(editing && shown && !pending && !error && "grid grid-cols-2 gap-2")}>
            {editing && shown && !pending && !error && (
              <figure className="flex min-w-0 flex-col gap-1">
                {/* eslint-disable-next-line @next/next/no-img-element -- from media storage */}
                <img src={editing.url} alt="Original" className="w-full rounded-xl border bg-muted object-contain" style={{ aspectRatio: `${editing.width} / ${editing.height}` }} />
                <figcaption className="text-xs text-muted-foreground">Original</figcaption>
              </figure>
            )}
            <figure className="flex min-w-0 flex-col gap-1">
            <div
              // Beside the original, its own shape only (as the original's), so the two line up; alone, at least room for the states.
              className={cn("flex items-center justify-center overflow-hidden rounded-xl border bg-muted", !(editing && shown && !pending && !error) && "min-h-48")}
              style={shown ? { aspectRatio: `${shown.width} / ${shown.height}` } : undefined}
            >
              {pending ? (
                <p className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
                  <LoaderCircleIcon className="size-4 animate-spin" aria-hidden />
                  Generating, up to half a minute…
                </p>
              ) : error ? (
                <p role="alert" className="p-4 text-sm text-destructive-foreground">
                  {error}
                </p>
              ) : shown ? (
                // eslint-disable-next-line @next/next/no-img-element -- from media storage
                <img src={shown.url} alt={`Try ${selected + 1}`} className="size-full object-contain" />
              ) : (
                <ImageIcon className="size-8 text-muted-foreground" aria-hidden />
              )}
            </div>
            {editing && shown && !pending && !error && (
              <figcaption className="text-xs text-muted-foreground">
                {/* Counted among this image's own tries; one made for another image is just its try. */}
                {tries.filter(ours).includes(shown) ? `Edited · ${tries.filter(ours).indexOf(shown) + 1} of ${tries.filter(ours).length}` : `Try ${selected + 1}`}
              </figcaption>
            )}
            </figure>
            </div>
            {tries.length > 0 && (
              <>
                <div className="flex flex-col gap-2" role="group" aria-labelledby={`${id}-tries`}>
                  <span id={`${id}-tries`} className="text-sm font-medium">
                    Tries
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {tries.map((each, index) => (
                      <button
                        key={each.id}
                        type="button"
                        aria-label={`Try ${index + 1}`}
                        aria-pressed={index === selected}
                        onClick={() => {
                          setSelected(index);
                          setError(null);
                          setUseError(null);
                        }}
                        className={cn("size-12 overflow-hidden rounded-md border", index === selected && "ring-2 ring-primary")}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element -- from media storage */}
                        <img src={each.url} alt="" className="size-full object-cover" />
                      </button>
                    ))}
                  </div>
                </div>
                {/* Only with its image shown: not over an error or the next one being made. */}
                {shown && !pending && !error && (
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={refineFull}
                      focusableWhenDisabled
                      aria-describedby={refineFull ? `${id}-refine-full` : undefined}
                      onClick={() => {
                        add(shown, true);
                        promptRef.current?.focus();
                      }}
                    >
                      Refine this one
                    </Button>
                    {/* An attachment link: the browser saves it and stays here. */}
                    <Button type="button" variant="outline" size="sm" disabled={using} focusableWhenDisabled onClick={() => fresh(shown, ({ download }) => window.location.assign(download))}>
                      <DownloadIcon />
                      Download
                    </Button>
                    {alsoUse && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={using}
                        focusableWhenDisabled
                        onClick={() => fresh(shown, ({ src, urls }) => alsoUse.onUse({ id: shown.id, url: src, width: shown.width, height: shown.height, urls }))}
                      >
                        {alsoUse.label}
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      disabled={using}
                      focusableWhenDisabled
                      onClick={() => fresh(shown, ({ src, urls }) => onUse({ id: shown.id, url: src, width: shown.width, height: shown.height, urls }))}
                    >
                      {useLabel}
                    </Button>
                  </div>
                )}
                {shown && !pending && !error && refineFull && (
                  <p id={`${id}-refine-full`} className="text-right text-xs text-muted-foreground">
                    At most {MAX_IMAGE_REFERENCES} references: remove one to refine
                  </p>
                )}
                {useError && (
                  <p role="alert" className="text-sm text-destructive-foreground">
                    {useError}
                  </p>
                )}
              </>
            )}
          </div>
        </div>
        <DialogFooter className="items-center">
          {credits && <span className="text-xs text-muted-foreground">Uses credits</span>}
          {/* The dialog's one primary: Generate until there's an image to use, then the image's own action. */}
          <Button
            type="button"
            variant={shown ? "outline" : "default"}
            // Not while a try is being used either: one made meanwhile would land with the image it replaced.
            disabled={pending || uploading || using || !prompt.trim() || !sizeOk}
            focusableWhenDisabled
            onClick={generate}
          >
            <SparklesIcon />
            {pending ? "Generating…" : editing && tries.some(ours) ? "Try again" : "Generate"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
