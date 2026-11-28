import type { Access, WithoutAccess } from "@/lib/read-access";

/** The docs' forms, as the server's actions and the browser's saves read them. */

/** A form's "Who can read" (WhoCanRead): its access, with its ticked groups only for "groups", and "People without access". Checked by the operation. */
export function accessFrom(formData: FormData): { access?: Access; groups?: string[]; noAccess?: WithoutAccess } {
  const access = (formData.get("access") || undefined) as Access | undefined;
  const noAccess = (formData.get("noAccess") || undefined) as WithoutAccess | undefined;
  return { ...(access && { access, groups: access === "groups" ? formData.getAll("groups").map(String) : [] }), ...(noAccess && { noAccess }) };
}

/** A form's text field, or undefined if the form hasn't got it (it stays as it is). */
export const textField = (formData: FormData, key: string) => (formData.has(key) ? String(formData.get(key)) : undefined);

/** The landing a tab's settings form picks (the operation checks it: an unknown one is refused, "page" needs a page). */
type Landing = string;

/**
 * A collection's form as the operation takes it: a new one (`slug` null), in the one the form's `parent` names if any,
 * else in the form's `tab` (if the docs have tabs); or collection `slug`'s changes: its name, description, icon, the one
 * it's in (`parent`, empty for the top level) and who can read it. Only the fields the form has change (a collection's
 * settings save its details and its access apart).
 */
export function collectionInput(slug: string | null, formData: FormData) {
  const input = {
    name: textField(formData, "name"),
    description: textField(formData, "description"),
    ...accessFrom(formData),
    // A Lucide icon's name; empty for none.
    icon: formData.has("icon") ? String(formData.get("icon")) || null : undefined,
  };
  const parent = String(formData.get("parent") ?? "") || null;
  return slug === null
    ? { kind: "create" as const, input: { ...input, name: input.name ?? "", parent, tab: parent ? undefined : String(formData.get("tab") ?? "") || undefined } }
    : { kind: "update" as const, input: { slug, ...input, parent: formData.has("parent") ? parent : undefined } };
}

/** A tab's form as the operation takes it: a new one (`slug` null), or tab `slug`'s settings (its name and landing page) or who can read it, the fields the form has. */
export function tabInput(slug: string | null, formData: FormData) {
  const name = textField(formData, "name");
  const landing = (formData.get("landing") || undefined) as Landing | undefined;
  const landingPage = landing === "page" ? String(formData.get("landingPage") ?? "") || undefined : undefined;
  return slug === null ? { kind: "create" as const, input: { name: name ?? "" } } : { kind: "update" as const, input: { slug, name, landing, landingPage, ...accessFrom(formData) } };
}
