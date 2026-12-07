import type { ReactNode } from "react";

import { helpInWidget } from "@/lib/app-portal";
import { TUTI_HELP } from "@/lib/tuti-help";

/**
 * A link to a page of Tuti's help center (`page`: an article's slug, or "<reference>/<operation>"): in the team app's
 * widget where that's Tuti's own help center (the widget takes a plain click; others still open the page), else in a new tab.
 */
export function HelpLink({ page, className, children }: { page: string; className?: string; children: ReactNode }) {
  const widget = helpInWidget();
  return (
    <a href={`${TUTI_HELP}/${page}`} target="_blank" rel="noreferrer" data-tuti-article={widget ? page : undefined} className={className}>
      {children}
      {!widget && <span className="sr-only"> (opens in a new tab)</span>}
    </a>
  );
}
