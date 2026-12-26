"use client";

import NextLink, { useLinkStatus } from "next/link";
import { type ComponentProps, type RefObject, useImperativeHandle, useLayoutEffect, useRef } from "react";

/**
 * Next.js's Link without its prefetch, for every link in the app (eslint.config.mjs refuses next/link elsewhere). Every
 * page here is rendered per request and none has a loading.tsx, so what a prefetch brings holds nothing a click can show,
 * and the server runs the page's layout and metadata for it: for each link in view, and again after every refresh. Nor on
 * hover: with `prefetch={false}` Next.js asks for nothing until the click. `prefetch` (true) reads the whole page ahead,
 * content too: only for a link most people click (the widget's tabs).
 */
export default function Link({ prefetch = false, ...props }: ComponentProps<typeof NextLink>) {
  return <NextLink prefetch={prefetch} {...props} />;
}

/**
 * A link to one of a list's things, one of them open at a time (`data-one-open` on the list): from the press until its
 * page is here, it looks open and the open one doesn't (`opened:`, packages/ui/src/globals.css). Next.js says when: not
 * for a click that opens a tab, and no longer once they go elsewhere. Only a look: `aria-current` stays the page's.
 */
export function ItemLink({ ref, children, ...props }: ComponentProps<typeof NextLink>) {
  const link = useRef<HTMLAnchorElement>(null);
  useImperativeHandle(ref, () => link.current!);
  return (
    <Link ref={link} {...props}>
      <Pressed link={link} />
      {children}
    </Link>
  );
}

/**
 * Marks its link's item (the `<li>` it's in, else the link) and the open one, by hand: marked by a node added, or found
 * by a `:has()` or from the list down, they have the browser restyle the whole list (130 ms of a press on a slow phone).
 */
function Pressed({ link }: { link: RefObject<HTMLAnchorElement | null> }) {
  const { pending } = useLinkStatus();
  useLayoutEffect(() => {
    if (!pending) {
      return;
    }
    const item = link.current!.closest("li") ?? link.current!;
    const open = item.closest("[data-one-open]")!.querySelectorAll('[data-active], [data-selected], [aria-current="page"]');
    const mark = (on: boolean) => {
      item.toggleAttribute("data-opening", on);
      open.forEach((one) => one.toggleAttribute("data-let-go", on));
    };
    mark(true);
    return () => mark(false);
  }, [pending, link]);
  return null;
}
