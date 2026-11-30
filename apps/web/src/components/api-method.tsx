import type { ApiOperation } from "@tuti/shared/api-reference";

import { cn } from "@/lib/utils";

/**
 * A method's colour (`--method`, its text in it), in hues the portal keeps whatever the project's accent (statuses',
 * destructive red): the accent itself isn't for labels. Reading in the Planned status's blue, adding in the Completed
 * status's green, changing in orange, deleting in red (the darker one made for small text: 4.5:1 on the pill's tint),
 * others grey. GraphQL's likewise: a query reads, a mutation changes (the Completed status's green, as a POST), a
 * subscription listens (the Under review status's purple).
 */
const METHOD_COLOUR: Partial<Record<ApiOperation["kind"], string>> = {
  GET: "[--method:var(--color-status-planned)]",
  POST: "[--method:var(--color-status-completed)]",
  PUT: "[--method:var(--color-status-in-progress)]",
  PATCH: "[--method:var(--color-status-in-progress)]",
  DELETE: "[--method:var(--color-destructive-foreground)]",
  query: "[--method:var(--color-status-planned)]",
  mutation: "[--method:var(--color-status-completed)]",
  subscription: "[--method:var(--color-status-under-review)]",
};

/** Kinds as the tree's pill fits them; read out whole. */
const SHORT: Partial<Record<ApiOperation["kind"], string>> = { DELETE: "del", OPTIONS: "opt", mutation: "mut", subscription: "sub" };

/**
 * An operation's method as a small coloured label (GraphQL's: "query", "mutation"). `pill`: the tree's, short ("del",
 * "mut") in a fixed-width soft tint of its colour, filled solid on the current page's row (`group/operation`).
 */
export function Method({ kind, pill, className }: { kind: ApiOperation["kind"]; pill?: boolean; className?: string }) {
  const label = pill && SHORT[kind];
  return (
    <span
      className={cn(
        "shrink-0 font-mono font-semibold uppercase text-(--method)",
        METHOD_COLOUR[kind] ?? "[--method:var(--color-muted-foreground)]",
        pill
          ? "mt-0.5 w-11 rounded-[5px] bg-(--method)/10 text-center text-[0.625rem] leading-4 group-aria-[current=page]/operation:bg-(--method) group-aria-[current=page]/operation:text-white dark:group-aria-[current=page]/operation:text-background"
          : "text-xs tracking-wide",
        className,
      )}
    >
      {label ? (
        <>
          <span aria-hidden>{label}</span>
          <span className="sr-only">{kind}</span>
        </>
      ) : (
        kind
      )}
    </span>
  );
}
