"use client";

import { UPLOAD_IMAGE_TYPES } from "@tuti/content/media";
import { CameraIcon, GridIcon, ImageIcon, MoveUpRightIcon, SquareIcon, Undo2Icon, XIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { fitted, type Mark, render, toImage, type Tool } from "@/lib/annotate";

type Source = { image: CanvasImageSource; width: number; height: number };
/** The marked-up screenshot, ready to upload with the post, and its preview's address. */
export type Shot = { blob: Blob; url: string };

/** The browser's own screen capture (phones have none). Read after hydration: the server never knows. */
const useCanCapture = () =>
  useSyncExternalStore(
    () => () => {},
    () => typeof navigator.mediaDevices?.getDisplayMedia === "function",
    () => false,
  );

/** One frame of the tab the person picks (the current one offered first), the capture stopped at once. */
async function captureTab(): Promise<Source> {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: "browser" },
    audio: false,
    preferCurrentTab: true,
    selfBrowserSurface: "include",
  } as DisplayMediaStreamOptions);
  try {
    const video = document.createElement("video");
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    if (video.requestVideoFrameCallback) {
      await new Promise((resolve) => video.requestVideoFrameCallback(resolve));
    }
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")!.drawImage(video, 0, 0);
    return { image: canvas, width: canvas.width, height: canvas.height };
  } finally {
    stream.getTracks().forEach((track) => track.stop());
  }
}

/**
 * "Attach a screenshot" in the widget's post form: the tab captured (or, where it can't be, "Attach an image"), marked
 * up with a blur, a box or an arrow, then kept as `shot` until the post goes.
 */
/** `busy`: the post is going (with `shot`), so it can't be changed until it's gone or failed. */
export function ScreenshotAttach({ shot, onShot, onEditing, busy }: { shot: Shot | null; onShot: (shot: Shot | null) => void; onEditing: (editing: boolean) => void; busy: boolean }) {
  const t = useTranslations("widget");
  const capture = useCanCapture();
  // Refused or not allowed here (an older loader's frame, a site's own policy): a file instead.
  const [captureFailed, setCaptureFailed] = useState(false);
  const [source, setSource] = useState<Source | null>(null);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  // Where the focus goes once the control in use is gone: the preview's Remove after Add, else the attach button.
  const focusAfter = useRef<string | null>(null);
  // While the editor's open the post waits (Submit post off): a screenshot not yet added would be left out.
  const edit = (next: Source | null, focus?: string) => {
    focusAfter.current = focus ?? null;
    setSource(next);
    onEditing(!!next);
  };

  // Gone with its editor open (the person signed out meanwhile): the post no longer waits.
  const editing = useRef(onEditing);
  useEffect(() => {
    editing.current = onEditing;
  });
  useEffect(() => () => editing.current(false), []);
  useEffect(() => {
    const focus = focusAfter.current;
    focusAfter.current = null;
    if (focus) {
      root.current?.querySelector<HTMLElement>(focus)?.focus();
    }
  }, [source, shot]);

  // Marked as editing before the capture or the file is read (the post waits meanwhile), and given up if it fails.
  // Never while the post is going: what it sends is already settled.
  // One read at a time (a second press while the first's capture or file is being read does nothing): one failing
  // mustn't let the post go while the other's still coming, nor a late one replace an image being marked up.
  const reading = useRef(false);
  const [readingShown, setReadingShown] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const open = async (read: () => Promise<Source>, failed: () => void) => {
    if (busy || reading.current) {
      return;
    }
    reading.current = true;
    setReadingShown(true);
    setError(null);
    onEditing(true);
    try {
      const opened = await read().catch(() => null);
      // Gone meanwhile (its cleanup already said it's not editing): nothing more to say.
      if (!mounted.current) {
        return;
      }
      if (opened) {
        edit(opened);
      } else {
        onEditing(false);
        failed();
      }
    } finally {
      reading.current = false;
      if (mounted.current) {
        setReadingShown(false);
      }
    }
  };

  const remove = () => {
    focusAfter.current = "button";
    onShot(null);
  };

  return (
    <div ref={root}>
      {source ? (
        <ScreenshotEditor
          source={source}
          onCancel={() => edit(null, "button")}
          onDone={(blob) => {
            edit(null, "[data-remove]");
            onShot({ blob, url: URL.createObjectURL(blob) });
          }}
        />
      ) : shot ? (
        <div className="relative w-fit">
          {/* eslint-disable-next-line @next/next/no-img-element -- a local preview (an object URL), not a served image. */}
          <img src={shot.url} alt={t("screenshot")} className="max-h-32 rounded-md border" />
          <Button type="button" size="icon-xs" variant="secondary" aria-label={t("removeFile", { name: t("screenshot") })} data-remove disabled={busy} focusableWhenDisabled className="absolute top-1 right-1" onClick={remove}>
            <XIcon aria-hidden />
          </Button>
        </div>
      ) : (
        // The ghost buttons' icons in line with the text above.
        <div className="-ml-2.5 flex flex-wrap items-center gap-2">
          {capture && (
            <Button type="button" variant="ghost" size="sm" disabled={busy || readingShown} focusableWhenDisabled onClick={() => open(captureTab, () => setCaptureFailed(true))}>
              <CameraIcon aria-hidden />
              {t("attachScreenshot")}
            </Button>
          )}
          {(!capture || captureFailed) && (
            <Button type="button" variant="ghost" size="sm" disabled={busy || readingShown} focusableWhenDisabled onClick={() => !busy && !reading.current && picker.current?.click()}>
              <ImageIcon aria-hidden />
              {t("attachImage")}
            </Button>
          )}
          <input
            ref={picker}
            type="file"
            hidden
            aria-label={t("attachImage")}
            accept={UPLOAD_IMAGE_TYPES.join(",")}
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) {
                return;
              }
              await open(
                () => createImageBitmap(file).then((image) => ({ image, width: image.width, height: image.height })),
                () => setError(t("couldntOpenImage")),
              );
            }}
          />
          {error && (
            <p role="alert" className="basis-full pl-2.5 text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

const TOOLS: { tool: Tool; icon: typeof GridIcon; label: "blur" | "box" | "arrow" }[] = [
  { tool: "blur", icon: GridIcon, label: "blur" },
  { tool: "box", icon: SquareIcon, label: "box" },
  { tool: "arrow", icon: MoveUpRightIcon, label: "arrow" },
];

/** The screenshot on a canvas at its export size (shown at the panel's width), marked by pointer or touch. */
function ScreenshotEditor({ source, onCancel, onDone }: { source: Source; onCancel: () => void; onDone: (blob: Blob) => void }) {
  const t = useTranslations("widget");
  const cancel = useTranslations("feedback")("cancel");
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = fitted(source.width, source.height);
  // The blur first: the page may show someone's own details, and posts are public unless their board says otherwise.
  const [tool, setTool] = useState<Tool>("blur");
  const [marks, setMarks] = useState<Mark[]>([]);
  const [draft, setDraft] = useState<Mark | null>(null);
  const first = useRef<HTMLButtonElement>(null);
  const group = useRef<HTMLDivElement>(null);

  useEffect(() => first.current?.focus(), []);
  // Escape cancels wherever the focus is while it's open (drawing leaves it on the page), never closing the panel too:
  // the panel's own Escape closes only once the key has been handled, and not when it was (preventDefault).
  // Cancelled (or gone) while Add's export is still being written: what it writes is dropped, never attached.
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => void (live.current = false);
  }, []);
  const cancelEditor = () => {
    live.current = false;
    onCancel();
  };
  const done = (blob: Blob | null) => blob && live.current && onDone(blob);
  const cancelled = useRef(cancelEditor);
  useEffect(() => {
    cancelled.current = cancelEditor;
  });
  useEffect(() => {
    // Only its own Escape: on the page (where drawing leaves the focus) or within it. One another control has handled
    // (the details' / menu closing), or meant for another (a field), leaves the marks be.
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as Node | null;
      if (event.key !== "Escape" || event.defaultPrevented || !(target === document.body || group.current?.contains(target))) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      cancelled.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    const context = canvas.current?.getContext("2d", { willReadFrequently: true });
    if (context) {
      render(context, source.image, draft ? [...marks, draft] : marks);
    }
  }, [source, marks, draft]);

  // From its content's corner (inside its border), at the size it's shown.
  const at = ({ nativeEvent, currentTarget }: React.PointerEvent<HTMLCanvasElement>) =>
    toImage(nativeEvent.offsetX, nativeEvent.offsetY, { left: 0, top: 0, width: currentTarget.clientWidth, height: currentTarget.clientHeight }, size);

  return (
    <div
      ref={group}
      role="group"
      aria-label={t("screenshot")}
      className="flex flex-col gap-2"
    >
      <div className="-ml-2.5 flex flex-wrap items-center gap-1">
        {TOOLS.map(({ tool: each, icon: Icon, label }, index) => (
          <Button key={each} ref={index === 0 ? first : undefined} type="button" size="sm" variant={tool === each ? "secondary" : "ghost"} aria-pressed={tool === each} onClick={() => setTool(each)}>
            <Icon aria-hidden />
            {t(label)}
          </Button>
        ))}
        <Button type="button" size="sm" variant="ghost" disabled={marks.length === 0} onClick={() => setMarks((all) => all.slice(0, -1))}>
          <Undo2Icon aria-hidden />
          {t("undo")}
        </Button>
      </div>
      <canvas
        ref={canvas}
        width={size.width}
        height={size.height}
        aria-label={t("screenshot")}
        // Within the panel's height too (keeping its shape), so Add stays in reach on a phone: touches on it draw, never scroll.
        className="h-auto max-h-[60dvh] w-auto max-w-full cursor-crosshair touch-none self-center rounded-md border"
        // Focused as it's drawn on (out of the tab order: the tools come first), so the focus stays in the editor and
        // its Escape is the editor's.
        tabIndex={-1}
        onPointerDown={(event) => {
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          const point = at(event);
          setDraft({ tool, from: point, to: point });
        }}
        onPointerMove={(event) => draft && setDraft({ ...draft, to: at(event) })}
        onPointerUp={(event) => {
          const mark = draft && { ...draft, to: at(event) };
          setDraft(null);
          // A tap isn't a mark.
          if (mark && Math.hypot(mark.to.x - mark.from.x, mark.to.y - mark.from.y) > 4) {
            setMarks((all) => [...all, mark]);
          }
        }}
        onPointerCancel={() => setDraft(null)}
      />
      <p className="text-sm text-muted-foreground">{t("shownWithPost")}</p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={cancelEditor}>
          {cancel}
        </Button>
        {/* Secondary: Submit post is the tab's one primary. */}
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!!draft}
          onClick={() =>
            // WebP where the browser writes it, else JPEG (Safari's PNG of a photo can pass the upload's size cap).
            canvas.current?.toBlob(
              (blob) => (blob?.type === "image/webp" ? done(blob) : canvas.current?.toBlob(done, "image/jpeg", 0.9)),
              "image/webp",
              0.9,
            )
          }
        >
          {t("addScreenshot")}
        </Button>
      </div>
    </div>
  );
}
