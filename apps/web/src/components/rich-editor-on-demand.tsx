"use client";

import dynamic from "next/dynamic";
import { type ComponentProps, Suspense } from "react";

import type { RichEditor } from "@/components/rich-editor";
import { cn } from "@/lib/utils";

/** Fetches the editor's script, for a screen someone is likely to write on next. */
export const loadEditor = () => import("@/components/rich-editor");

const RETRY_MS = 2000;
/** After a fetch that failed (a dropped connection): again till it's there. React would keep a failure for good, and take the page down with it. */
const again = (): ReturnType<typeof loadEditor> => new Promise<void>((resolve) => setTimeout(resolve, RETRY_MS)).then(loadEditor).catch(again);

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
          </div>
        </div>
      }
    >
      <Editor {...props} />
    </Suspense>
  );
}
