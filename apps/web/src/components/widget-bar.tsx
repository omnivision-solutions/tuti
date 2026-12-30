"use client";

import { ArrowUpRightIcon, ChevronLeftIcon } from "lucide-react";
import Link from "@/components/link";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";

import { IconTooltip } from "@/components/icon-tooltip";
import { buttonVariants } from "@/components/ui/button";
import { WidgetClose } from "@/components/widget-close";
import { cn } from "@/lib/utils";

/** The header's icon buttons: the tab header's own (its Close), so Close doesn't change as a screen opens; a link drawn as one presses as one. */
const ICON = "widget-press-icon";

/**
 * The header of a screen under a tab: Back, a short title saying what the screen is or where it belongs (every screen has
 * one), its own portal page in a new tab (`open`, where it has one) and Close, in one row on the panel's surface, the
 * tab header's height, title size and icons. Pinned at the top
 * of what scrolls, so a long item's way out stays in view (on a phone, where the panel is the whole screen, as anywhere):
 * it starts where the scroller's padding would and sticks at its very top, the padding taken into it; a hairline under it.
 */
export function WidgetBar({ back, onBack, backLabel, backLang, title, titleLang, headingId, open }: {
  back: string;
  /** Back in the panel itself (a new post, whose form is the address's `new`): `back` is then only where it goes before the page's script runs. */
  onBack?: () => void;
  /** Back's name where it says where it goes (Home, for a post opened from there); else "Back". */
  backLabel?: string;
  /** Back's name's language where it's the team's words (a collection's name), not the panel's. */
  backLang?: string;
  title: string;
  /** The title's language where it's the team's words, not the panel's. */
  titleLang?: string;
  /**
   * The title as the screen's heading (an h1 with this id), where it's the screen's only name (a new post, a collection);
   * the others have their own h1 in what scrolls (a post's title, an article's), the bar's title only a label.
   */
  headingId?: string;
  open?: string;
}) {
  const t = useTranslations("widget");
  // Not in an inline panel (WidgetClose): the loader opens it with `display=inline`.
  const inline = useSearchParams().get("display") === "inline";
  const label = backLabel ?? t("back");
  const Title = headingId ? "h1" : "p";
  // What's scrolled to (a focused row, a heading) lands under it however tall it is (a heading that wraps): the scroller's
  // padding follows its height, over the page's own for one line (`scroll-pt-14`).
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    const header = bar.current!;
    const scroller = header.closest<HTMLElement>("[data-widget-scroll]");
    if (!scroller) {
      return;
    }
    const observer = new ResizeObserver(() => {
      scroller.style.scrollPaddingTop = `${header.offsetHeight + 8}px`;
    });
    observer.observe(header);
    return () => {
      observer.disconnect();
      scroller.style.scrollPaddingTop = "";
    };
  }, []);
  return (
    <header ref={bar} className={cn("sticky -top-4 z-10 -mx-4 -mt-4 flex gap-1 self-stretch border-b bg-card py-2 pr-4 pl-2", headingId ? "items-start" : "items-center")}>
      {/* No tooltip: one opening under the pointer as Back's move starts cuts the move short. */}
      {/* Its name in its own language where it's the team's words (an aria-label can't say which). */}
      <Link
        href={back}
        onClick={
          onBack &&
          ((event) => {
            event.preventDefault();
            onBack();
          })
        }
        aria-label={backLang ? undefined : label} className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), ICON)}>
        <ChevronLeftIcon aria-hidden className="size-[1.125rem]" />
        {backLang && (
          <span lang={backLang} className="sr-only">
            {label}
          </span>
        )}
      </Link>
      {/* The screen's only name wraps, never cut (its first line level with the icons); a label is one line. */}
      <Title id={headingId} lang={titleLang} className={cn("min-w-0 flex-1 font-heading text-base font-semibold", headingId ? "py-1 break-words" : "truncate")}>
        {title}
      </Title>
      {open && (
        <IconTooltip label={t("openInNewTab")}>
          <Link href={open} target="_blank" aria-label={t("openInNewTab")} className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), ICON)}>
            <ArrowUpRightIcon aria-hidden />
          </Link>
        </IconTooltip>
      )}
      <WidgetClose inline={inline} className={ICON} />
    </header>
  );
}
