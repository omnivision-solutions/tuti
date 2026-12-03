"use client";

import { UPLOAD_IMAGE_TYPES } from "@tuti/content";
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
export function ScreenshotAttach({ shot, onShot }: { shot: Shot | null; onShot: (shot: Shot | null) => void }) {
  const t = useTranslations("widget");
  const capture = useCanCapture();
  // Refused or not allowed here (an older loader's frame, a site's own policy): a file instead.
  const [captureFailed, setCaptureFailed] = useState(false);
  const [source, setSource] = useState<Source | null>(null);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  // Each preview's address goes once it's replaced or removed.
  useEffect(() => () => void (shot && URL.revokeObjectURL(shot.url)), [shot]);

  if (source) {
    return (
      <ScreenshotEditor
        source={source}
        onCancel={() => setSource(null)}
        onDone={(blob) => {
          setSource(null);
          onShot({ blob, url: URL.createObjectURL(blob) });
        }}
      />
    );
  }
  if (shot) {
    return (
      <div className="relative w-fit">
        {/* eslint-disable-next-line @next/next/no-img-element -- a local preview (an object URL), not a served image. */}
        <img src={shot.url} alt={t("screenshot")} className="max-h-32 rounded-md border" />
        <Button type="button" size="icon-xs" variant="secondary" aria-label={t("removeFile", { name: t("screenshot") })} className="absolute top-1 right-1" onClick={() => onShot(null)}>
          <XIcon aria-hidden />
        </Button>
      </div>
    );
  }
  return (
    // The ghost buttons' icons in line with the text above.
    <div className="-ml-2.5 flex flex-wrap items-center gap-2">
      {capture && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={async () => {
            setError(null);
            await captureTab().then(setSource, () => setCaptureFailed(true));
          }}
        >
          <CameraIcon aria-hidden />
          {t("attachScreenshot")}
        </Button>
      )}
      {(!capture || captureFailed) && (
        <Button type="button" variant="ghost" size="sm" onClick={() => picker.current?.click()}>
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
          setError(null);
          await createImageBitmap(file).then(
            (image) => setSource({ image, width: image.width, height: image.height }),
            () => setError(t("couldntOpenImage")),
          );
        }}
      />
      {error && <p className="basis-full pl-2.5 text-sm text-destructive">{error}</p>}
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

  useEffect(() => first.current?.focus(), []);
  useEffect(() => {
    const context = canvas.current?.getContext("2d", { willReadFrequently: true });
    if (context) {
      render(context, source.image, draft ? [...marks, draft] : marks);
    }
  }, [source, marks, draft]);

  const at = (event: React.PointerEvent<HTMLCanvasElement>) => toImage(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect(), size);

  return (
    <div
      role="group"
      aria-label={t("screenshot")}
      className="flex flex-col gap-2"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        }
      }}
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
        className="h-auto w-full cursor-crosshair touch-none rounded-md border"
        onPointerDown={(event) => {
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
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          {cancel}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!!draft}
          onClick={() =>
            // WebP where the browser writes it (smaller), else PNG.
            canvas.current?.toBlob((blob) => blob && onDone(blob), "image/webp", 0.9)
          }
        >
          {t("addScreenshot")}
        </Button>
      </div>
    </div>
  );
}
