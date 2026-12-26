"use client";

import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { type ComponentProps, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { RichEditor } from "@/components/rich-editor";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Fetches the editor's script, for a screen someone is likely to write on next. */
export const loadEditor = () => import("@/components/rich-editor");

const RETRY_MS = 2000;
/** The fetches that failed so far, once a form has shown its box: after a few, the box says so. */
let failures = 0;
const SAID_AFTER = 3;
const boxes = new Set<() => void>();
const subscribe = (box: () => void) => (boxes.add(box), () => void boxes.delete(box));
/** After a fetch that failed (a dropped connection): again till it's there, less and less often (half a minute at most). React would keep a failure for good, and take the page down with it. */
const again = (): ReturnType<typeof loadEditor> => {
  failures++;
  boxes.forEach((box) => box());
  return new Promise<void>((resolve) => setTimeout(resolve, RETRY_MS * 2 ** Math.min(failures - 1, 4))).then(loadEditor).catch(again);
};

// Its own import(), written here, is how a page that shows a form has the script preloaded with its HTML.
const Editor = dynamic(() => import("@/components/rich-editor").catch(again).then((module) => module.RichEditor));

/**
 * RichEditor for the posts' and comments' forms, its script (a quarter of the widget panel's) fetched once a form shows it
 * rather than with every page that has one to open. Till then its box, empty and one line tall (as the widget's docked one is
 * till it's written in), its field sending what it started with.
 */
export function RichEditorOnDemand(props: ComponentProps<typeof RichEditor>) {
  return (
    <Suspense
      fallback={
        <div className="flex w-full flex-col gap-1">
          <div className={cn(!props.bare && "min-h-[2.375rem] w-full rounded-lg border border-input dark:bg-input/30")}>
            <input type="hidden" name={props.name} value={props.initial ? JSON.stringify(props.initial) : ""} />
            <OnItsWay label={props.label} bare={props.bare} />
          </div>
        </div>
      }
    >
      <Editor {...props} />
    </Suspense>
  );
}

/** The page read again; a post's title typed meanwhile in its address, which its form starts with (as after signing in). */
function readAgain(form: HTMLFormElement | null) {
  const title = form && new FormData(form).get("title");
  if (title) {
    const url = new URL(window.location.href);
    url.searchParams.set("title", String(title));
    window.history.replaceState(null, "", url);
  }
  window.location.reload();
}

/** Whether the form holds more than a title: something typed (a guest's name), or a screenshot, added or being marked up. */
const holdsMore = (form: HTMLFormElement) =>
  form.querySelector("canvas, [data-remove]") !== null ||
  [...form.querySelectorAll<HTMLInputElement>("input:not([type=hidden], [type=radio], [type=checkbox], [type=file])")].some(({ name, value }) => name !== "title" && value !== "");

/** A script that comes sooner than this comes unremarked. */
const SHOWN_AFTER_MS = 1000;

/**
 * The field to come, by its name ("Comment…"): for screen readers from the start, for everyone once it takes long. After a few
 * failed fetches with a way on: a page left open since before a deploy asks for a file that's gone, and only the page read
 * again knows the new one.
 */
function OnItsWay({ label, bare }: { label?: string; bare?: boolean }) {
  const t = useTranslations("widget");
  const failing = useSyncExternalStore(subscribe, () => failures >= SAID_AFTER, () => false);
  const [late, setLate] = useState(false);
  // Try again pressed on a form with more in it than reading the page again keeps: the browser asks first, in its own words.
  // Listening from when the button's there, as Chromium asks only for a press that came after; for that press alone.
  const ask = useRef(false);
  useEffect(() => {
    if (!failing) {
      return;
    }
    const leaving = (event: BeforeUnloadEvent) => {
      if (ask.current) {
        ask.current = false;
        event.preventDefault();
      }
    };
    window.addEventListener("beforeunload", leaving);
    return () => window.removeEventListener("beforeunload", leaving);
  }, [failing]);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), SHOWN_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div
      role="status"
      // Where the field's own first line will be, in its size: nothing moves as it comes.
      className={cn("flex items-center gap-1.5 text-[0.875rem] text-muted-foreground", bare ? "min-h-[1.375rem]" : "min-h-9 px-2.5", !late && !failing && "sr-only")}
    >
      {label}…
      {failing && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-[1.375rem] px-1.5 text-foreground"
          onClick={({ currentTarget: { form } }) => {
            ask.current = !!form && holdsMore(form);
            readAgain(form);
          }}
        >
          {t("tryAgainButton")}
        </Button>
      )}
    </div>
  );
}
