import type { Access, WithoutAccess } from "@/lib/read-access";
import type { Listing } from "@/lib/article-listing";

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

/** An article's collection and "Show the updated date" ("on" or "off") from a form, when it sends them (unchanged otherwise). */
function placeFrom(formData: FormData) {
  return {
    collection: formData.has("collection") ? String(formData.get("collection")) || null : undefined,
    showUpdatedDate: formData.has("showUpdatedDate") ? formData.get("showUpdatedDate") === "on" : undefined,
  };
}

/** The editor's `edited` field: a list, or nothing when it isn't one (the operation checks what's in it). */
function parseEdited(value: string): string[] | undefined {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? (parsed as string[]) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The editor's form as articles.create (`slug` null: a new draft, with the place picked in its Settings panel) or
 * articles.update take it: its title, text and place, and the versions it opened on, last showed and last saved, and
 * the sections its user changed since it last had the article (checked by the operation).
 */
export function articleInput(slug: string | null, formData: FormData) {
  return {
    // A saved article's editor sends its title only once its user changed it (since it opened or last saved): one it
    // didn't send stays as it is now (a teammate's rename since included).
    ...((slug === null || formData.has("title")) && { title: String(formData.get("title") ?? "") }),
    content: formData.get("content") ? JSON.parse(String(formData.get("content"))) : undefined,
    body: formData.get("content") ? undefined : "",
    ...placeFrom(formData),
    ...(slug === null && formData.has("description") && { description: String(formData.get("description") ?? "") }),
    // The version the editor opened on, and after a refusal the newest it showed.
    ...(formData.get("revision") && { revision: String(formData.get("revision")) }),
    ...(formData.get("seen") && { seen: String(formData.get("seen")) }),
    ...(formData.get("own") && { own: String(formData.get("own")) }),
    ...(formData.get("edited") && { edited: parseEdited(String(formData.get("edited"))) }),
  };
}

/**
 * An article's Settings panel as articles.update takes it: its collection and "Show the updated date", who can read it,
 * its listing, a slug the team sets (or one from the title, unticked), its meta description, keywords (separated by
 * commas or lines) and "Block search indexing". Not its title or text.
 */
export function articleSettingsInput(slug: string, formData: FormData) {
  return {
    slug,
    // Checked by the operation (an unknown listing is a 400).
    listing: (formData.get("listing") || undefined) as Listing | undefined,
    ...accessFrom(formData),
    newSlug: formData.get("customSlug") === "on" ? String(formData.get("newSlug") ?? "").trim() : null,
    description: String(formData.get("description") ?? ""),
    keywords: String(formData.get("keywords") ?? "")
      .split(/[,\n]/)
      .map((keyword) => keyword.trim())
      .filter(Boolean),
    noindex: formData.get("noindex") === "on",
    ...placeFrom(formData),
  };
}

/**
 * An article's version editor's form (in another language) as articles.saveVersion takes it: its title, its text as the
 * form sends it, the version it was read at, Publish (`intent`), and the sections behind whose new translation to take.
 */
export function articleVersionInput(formData: FormData) {
  const content = formData.get("content");
  return {
    title: String(formData.get("title") ?? ""),
    content: typeof content === "string" ? content : undefined,
    version: String(formData.get("version") ?? ""),
    publish: formData.get("intent") === "publish",
    take: formData.getAll("take").map(String),
  };
}
