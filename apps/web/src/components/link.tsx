"use client";

import NextLink from "next/link";
import type { ComponentProps } from "react";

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
