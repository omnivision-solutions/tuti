"use client";

import type { Doc } from "@tuti/content";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { type ComponentProps, type ComponentType, Suspense, useEffect, useRef, useState } from "react";

import type { RichEditor } from "@/components/rich-editor";
import { cn } from "@/lib/utils";

/** What a form asks of its box, whichever it is: the editor (Tiptap's), or the plain one in its place (PlainBox). */
type Box = { isEmpty: boolean; getJSON(): object; commands: { setContent(doc: Doc, options?: { emitUpdate?: boolean }): boolean; focus(at?: "end"): boolean } };
/** How it reads a document: whether there's nothing in it, and whether this box can show it. */
type Read = { isEmptyDoc(doc: Doc): boolean; readable(doc: Doc): boolean };
type Props = Omit<ComponentProps<typeof RichEditor>, "onCreate" | "onChange"> & { onCreate?: (box: Box, read: Read) => void; onChange?: (box: Box, read: Read) => void };

/** Fetches the editor's script, for a screen someone is likely to write on next. */
export const loadEditor = () => import("@/components/rich-editor");

const TRIES = 3;
const RETRY_MS = 2000;
/**
 * After a fetch that failed (a dropped connection; a page left open since before a deploy, whose file is gone): again, then
 * the plain box for as long as the page is open, so nothing is swapped under what's typed. Never a failure: React would keep
 * it for good, and take the page down with it.
 */
const again = async (failed = 1): Promise<ComponentType<Props>> => {
  if (failed === TRIES) {
    return PlainBox;
  }
  await new Promise((resolve) => setTimeout(resolve, RETRY_MS * failed));
  return loadEditor().then((module) => module.RichEditor, () => again(failed + 1));
};

// Its own import(), written here, is how a page that shows a form has the script preloaded with its HTML.
const Editor = dynamic<Props>(() => import("@/components/rich-editor").then((module) => module.RichEditor, () => again()));

/**
 * RichEditor for the posts' and comments' forms, its script (a quarter of the widget panel's) fetched once a form shows it
 * rather than with every page that has one to open.
 */
export function RichEditorOnDemand(props: Props) {
  return (
    <Suspense fallback={<OnItsWay {...props} />}>
      <Editor {...props} />
    </Suspense>
  );
}

const BOX = "w-full rounded-lg border border-input transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30";
/** A script that comes sooner than this comes unremarked. */
const SHOWN_AFTER_MS = 1000;

/**
 * The field to come, by its name ("Comment…"): for screen readers from the start, for everyone once it takes long. One line
 * tall (as the widget's docked one is till it's written in), sending what it started with.
 */
function OnItsWay({ name, label, initial, bare }: Props) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), SHOWN_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className={cn("w-full", !bare && BOX)}>
      <input type="hidden" name={name} value={initial ? JSON.stringify(initial) : ""} />
      {/* Where the field's own first line will be, in its size: nothing moves as it comes. */}
      <div role="status" className={cn("flex items-center text-[0.875rem] text-muted-foreground", bare ? "min-h-[1.375rem]" : "min-h-9 px-2.5", !late && "sr-only")}>
        {label}…
      </div>
    </div>
  );
}

/** Each line a paragraph, as the server takes a document; and back. */
const paragraphs = (text: string): Doc => ({ type: "doc", content: text.split("\n").filter((line) => line.trim()).map((line) => ({ type: "paragraph", content: [{ type: "text", text: line }] })) });
const lines = (doc: Doc) => (doc.content ?? []).map((paragraph) => paragraph.content?.[0]?.text ?? "").join("\n");
const PLAIN: Read = {
  isEmptyDoc: (doc) => !doc.content?.length,
  // Its text alone, with nothing lost: each paragraph one text and nothing else (by what's in it: the database puts keys in its own order).
  readable: (doc) =>
    (doc.content ?? []).every((node) => {
      const [text, ...more] = node.content ?? [];
      return Object.keys(node).sort().join() === "content,type" && node.type === "paragraph" && more.length === 0 && !!text && Object.keys(text).sort().join() === "text,type" && !text.text?.includes("\n");
    }),
};

/** A formatted text that can't be edited on this page: said as the editor says it of one it can't read, its save held as there. */
function NotHere({ name, initial }: Pick<Props, "name" | "initial">) {
  const t = useTranslations("editor");
  const note = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // Edit, which they pressed, went as this came.
    if (document.activeElement === document.body) note.current?.focus();
    const form = note.current?.closest("form");
    const hold = (event: SubmitEvent) => {
      event.preventDefault();
      event.stopPropagation();
      // Read out again: a press of Save otherwise says nothing.
      note.current?.focus();
    };
    form?.addEventListener("submit", hold);
    return () => form?.removeEventListener("submit", hold);
  }, []);
  return (
    <>
      <input type="hidden" name={name} value={JSON.stringify(initial)} />
      <p ref={note} role="alert" tabIndex={-1} className="text-sm text-destructive outline-none">
        {t("unreadable")}
      </p>
    </>
  );
}

/** A plain text box where the editor couldn't be had, its lines sent as paragraphs. A formatted text being edited (`initial`) would lose its formatting: NotHere. */
function PlainBox(props: Props) {
  const { name, label, placeholder, bare, textClassName, readOnly, invalid, describedBy, hintId, initial, onCreate, onChange } = props;
  const area = useRef<HTMLTextAreaElement>(null);
  const formatted = !!initial && !PLAIN.readable(initial);
  const [text, setText] = useState(() => (initial && !formatted ? lines(initial) : ""));
  const box = (now: string): Box => ({
    get isEmpty() {
      return !now.trim();
    },
    getJSON: () => paragraphs(now),
    commands: {
      setContent: (doc) => (setText((now = lines(doc))), true),
      // At its end, the only place asked for.
      focus: () => (area.current?.focus(), area.current?.setSelectionRange(now.length, now.length), true),
    },
  });
  useEffect(() => {
    if (!formatted) {
      onCreate?.(box(text), PLAIN);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as an editor is made.
  }, []);
  if (formatted) {
    return <NotHere name={name} initial={initial} />;
  }
  return (
    <div className={cn("w-full", !bare && BOX, !bare && invalid && "border-destructive ring-3 ring-destructive/20")}>
      <input type="hidden" name={name} value={text.trim() ? JSON.stringify(paragraphs(text)) : ""} />
      <textarea
        ref={area}
        // The role said, for the form's own rules for its box (the docked one's height and room for the arrow).
        role="textbox"
        rows={1}
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-describedby={[invalid && describedBy, hintId].filter(Boolean).join(" ") || undefined}
        placeholder={placeholder}
        readOnly={readOnly}
        value={text}
        onChange={({ target: { value } }) => {
          setText(value);
          onChange?.(box(value), PLAIN);
        }}
        className={cn("block w-full resize-none bg-transparent outline-none placeholder:text-muted-foreground [field-sizing:content]", bare ? cn("min-h-32", textClassName) : "compact-text min-h-20 px-2.5 py-2 pointer-coarse:text-base")}
      />
    </div>
  );
}
