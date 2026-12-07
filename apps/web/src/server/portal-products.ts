import { type Product, prisma } from "@tuti/db";

/**
 * The products the portal at `slug` has switched off (none for no such portal), for proxy.ts, which knows a portal by its
 * slug: an off product's pages are missing (docs/plan.md ST37).
 */
export async function productsOffAt(slug: string): Promise<Product[]> {
  return (await prisma.project.findUnique({ where: { slug }, select: { productsOff: true } }))?.productsOff ?? [];
}
