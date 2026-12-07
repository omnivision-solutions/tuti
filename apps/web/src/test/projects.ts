import { redirect } from "next/navigation";

import type { Product } from "@tuti/db";

import type { ProjectUse } from "@/lib/project-uses";

import { callerNow } from "./helpers";
import { said } from "./team";

/**
 * New project and its first run (projects.create, project.update's `products` and `uses`, sampleContent.*) through tRPC, as the person
 * acting (actAs): what they answer, or `{ error }`. Created, it goes to the project's setup, as the form does (a redirect,
 * for redirectTarget).
 */
export async function createProject(_prev: unknown, form: FormData) {
  const result = await said((await callerNow()).projects.create({ name: String(form.get("name") ?? ""), slug: String(form.get("slug") ?? "") }));
  if (result.project) {
    redirect(`/app/${result.project}/setup`);
  }
  return { error: result.error };
}

export async function setProjectUses(project: string, uses: string[]) {
  const { error } = await said((await callerNow()).project.update({ project, uses: uses as ProjectUse[] }));
  return error === undefined ? {} : { error };
}

export async function setProducts(project: string, products: Partial<Record<Product, boolean>>) {
  const { error } = await said((await callerNow()).project.update({ project, products }));
  return error === undefined ? {} : { error };
}

export async function addSampleContent(project: string) {
  return said((await callerNow()).sampleContent.add({ project }));
}

export async function removeSampleContent(project: string) {
  return said((await callerNow()).sampleContent.remove({ project }));
}
