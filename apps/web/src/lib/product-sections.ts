import type { Product } from "@tuti/db";
import { notFound } from "next/navigation";
import { cache, type ReactNode } from "react";

import { unlessForbidden } from "@/server/trpc/server";

/**
 * The project's frame (project.shell), read once a request: the project's layout, its tab's title and its products'
 * sections share it. Off the team, null (signed out: the sign-in page).
 */
export const projectShell = cache((project: string) => unlessForbidden((caller) => caller.project.shell({ project })));

/** Not found while the project has `product` off (docs/plan.md, ST39), or for someone off its team. */
export async function requireProduct(project: string, product: Product) {
  const shell = await projectShell(project);
  if (!shell || shell.productsOff.includes(product)) {
    notFound();
  }
}

/**
 * The layout of a product's section in the app (its pages, and its pages in Settings): an off product's addresses answer
 * as the app's 404, not as its operations' refusals. Its pages still check who's asking themselves.
 */
export function productSection(product: Product) {
  return async function ProductSection({ children, params }: { children: ReactNode; params: Promise<{ project: string }> }) {
    await requireProduct((await params).project, product);
    return children;
  };
}
