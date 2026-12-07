import type { ReactNode } from "react";

import { helpInWidget } from "@/lib/app-portal";
import { TUTI_HELP } from "@/lib/tuti-help";

/**
 * A link's attributes for a page of Tuti's help center (`page`: an article's slug, or "<reference>/<operation>"): in the
 * team app's widget where that's Tuti's own help center (the widget takes a plain click; others still open the page), else
 * in a new tab. With `label` (an icon's link), its name, saying so when it opens a new tab.
 */
export function helpLinkProps(page: string, label?: string) {
  const widget = helpInWidget();
  return {
    href: `${TUTI_HELP}/${page}`,
    target: "_blank",
    rel: "noreferrer",
    "data-tuti-article": widget ? page : undefined,
    "aria-label": label && (widget ? label : `${label} (opens in a new tab)`),
  };
}

/** A text link to a page of Tuti's help center (helpLinkProps), the new tab said to screen readers. */
export function HelpLink({ page, className, children }: { page: string; className?: string; children: ReactNode }) {
  const props = helpLinkProps(page);
  return (
    <a {...props} className={className}>
      {children}
      {!props["data-tuti-article"] && <span className="sr-only"> (opens in a new tab)</span>}
    </a>
  );
}
