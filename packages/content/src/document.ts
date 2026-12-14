import type { JSONContent } from "@tiptap/core";

import { isSafeLink, isVideo, videoPageUrl } from "./links";
import { emailImageKey, fileKey, imageKey, imageWidths, videoKey } from "./media";
import {
  IMAGE_ALIGNMENTS,
  IMAGE_SIZES,
  isCellSpan,
  isCodeFilename,
  isHostedVideo,
  isMediaId,
  isPixelSize,
  MAX_ALT_LENGTH,
  MAX_FILE_NAME_LENGTH,
  MAX_FILENAME_LENGTH,
  type Profile,
  schemaFor,
} from "./profiles";

/** Rich content as stored: ProseMirror JSON (never HTML). */
export type Doc = JSONContent & { type: "doc" };

/** Big enough for a long article, small enough that nobody stores megabytes of JSON. */
export const MAX_DOC_JSON_LENGTH = 200_000;

export type ParseResult = { ok: true; doc: Doc } | { ok: false; error: string };

/**
 * Checks content against a profile before it's stored: only the profile's nodes
 * and marks, in valid places, safe links and allowed videos. Returns it normalised
 * (unknown attributes dropped, links reduced to their href), which is what to store.
 */
export function parseDoc(profile: Profile, input: unknown): ParseResult {
  let value = input;
  if (typeof value === "string") {
    if (value.length > MAX_DOC_JSON_LENGTH) {
      return { ok: false, error: "This is too long." };
    }
    try {
      value = JSON.parse(value);
    } catch {
      return { ok: false, error: "This content couldn't be read." };
    }
  } else if (JSON.stringify(value ?? null).length > MAX_DOC_JSON_LENGTH) {
    return { ok: false, error: "This is too long." };
  }
  if (!value || typeof value !== "object" || (value as { type?: unknown }).type !== "doc") {
    return { ok: false, error: "This content couldn't be read." };
  }

  let doc: Doc;
  try {
    const node = schemaFor(profile).nodeFromJSON(value);
    node.check();
    doc = node.toJSON() as Doc;
  } catch {
    return { ok: false, error: "This content has something that isn't allowed here." };
  }

  let error: string | undefined;
  visit(doc, (node) => {
    // Uploaded videos go in articles (the team's): only they have uploads to play.
    if (node.type === "video" && !isVideo(node.attrs ?? {}) && !(profile === "article" && isHostedVideo(node.attrs ?? {}))) {
      error = "Only YouTube, Vimeo and Loom videos can be embedded.";
    }
    if (node.type === "image" && !isImageAttrs(node.attrs ?? {})) {
      error = "This image can't be used here.";
    }
    if (node.type === "file" && !isFileAttrs(node.attrs ?? {})) {
      error = "This file can't be used here.";
    }
    // A summary is the control that opens its details: it needs words, for readers and screen readers.
    if (node.type === "detailsSummary" && toPlainText(node) === "") {
      error = "Give each collapsible block a summary.";
    }
    if (node.type === "tableCell" || node.type === "tableHeader") {
      const { colspan, rowspan } = node.attrs ?? {};
      if (!isCellSpan(colspan) || !isCellSpan(rowspan)) {
        error = "This table can't be used here.";
      }
      // Column widths aren't shown anywhere.
      node.attrs = { colspan, rowspan, colwidth: null };
    }
    if (node.type === "codeBlock" && node.attrs && "filename" in node.attrs) {
      // Trimmed; an empty one is none.
      const filename = typeof node.attrs.filename === "string" ? node.attrs.filename.trim() || null : node.attrs.filename;
      node.attrs = { ...node.attrs, filename };
      if (filename !== null && !isCodeFilename(filename)) {
        error = `A code block's file name is one line of up to ${MAX_FILENAME_LENGTH} characters.`;
      }
    }
    // Seen before its code blocks (parents come first), so their labels aren't trimmed yet.
    if (node.type === "codeTabs" && !(node.content ?? []).every((tab) => typeof tab.attrs?.filename === "string" && tab.attrs.filename.trim())) {
      error = "Each code tab needs a label.";
    }
    for (const mark of node.marks ?? []) {
      if (mark.type === "link") {
        if (!isSafeLink(mark.attrs?.href)) {
          error = "Links must start with http://, https:// or mailto:.";
        }
        mark.attrs = { href: mark.attrs?.href };
      }
    }
  });
  return error ? { ok: false, error } : { ok: true, doc };
}

function isImageAttrs(attrs: Record<string, unknown>): boolean {
  return (
    isMediaId(attrs.mediaId) &&
    (IMAGE_SIZES as readonly unknown[]).includes(attrs.width) &&
    (IMAGE_ALIGNMENTS as readonly unknown[]).includes(attrs.align) &&
    typeof attrs.alt === "string" &&
    attrs.alt.length <= MAX_ALT_LENGTH
  );
}

/** A file's name and size are the upload's (the server sets them as it saves): here they need only be the right kind. */
function isFileAttrs(attrs: Record<string, unknown>): boolean {
  return (
    isMediaId(attrs.mediaId) &&
    typeof attrs.name === "string" &&
    attrs.name.length <= MAX_FILE_NAME_LENGTH &&
    (attrs.size === null || isPixelSize(attrs.size))
  );
}

/** Ids of the uploads (images, file attachments and uploaded videos) in a document, for checking and attaching them. */
export function mediaIdsIn(doc: JSONContent): string[] {
  const ids = new Set<string>();
  visit(doc, (node) => {
    if ((node.type === "image" || node.type === "file") && isMediaId(node.attrs?.mediaId)) {
      ids.add(node.attrs.mediaId);
    }
    if (node.type === "video" && isHostedVideo(node.attrs ?? {})) {
      ids.add(node.attrs!.id as string);
    }
  });
  return [...ids];
}

/** The stored files a document shows in place: its images' (every size, and the email JPEG) and uploaded videos', to sign their URLs. */
export function imageKeysIn(doc: JSONContent): string[] {
  const keys = new Set<string>();
  visit(doc, (node) => {
    const { mediaId, w } = node.attrs ?? {};
    if (node.type === "image" && isMediaId(mediaId) && isPixelSize(w)) {
      imageWidths(w).forEach((width) => keys.add(imageKey(mediaId, width)));
      keys.add(emailImageKey(mediaId));
    }
    if (node.type === "video" && isHostedVideo(node.attrs ?? {})) {
      keys.add(videoKey(node.attrs!.id as string));
    }
  });
  return [...keys];
}

/** The ids of a document's uploaded videos. */
export function hostedVideoIdsIn(doc: JSONContent): string[] {
  const ids: string[] = [];
  visit(doc, (node) => {
    if (node.type === "video" && isHostedVideo(node.attrs ?? {})) {
      ids.push(node.attrs!.id as string);
    }
  });
  return ids;
}

/** Sets attributes of every image node, e.g. its real size from the upload. */
export function updateImages(doc: JSONContent, attrs: (mediaId: string) => Record<string, unknown>): void {
  visit(doc, (node) => {
    if (node.type === "image" && isMediaId(node.attrs?.mediaId)) {
      node.attrs = { ...node.attrs, ...attrs(node.attrs.mediaId) };
    }
  });
}

/** The file attachments in a document: their stored file and the name to save it as, to sign their download links. */
export function filesIn(doc: JSONContent): { key: string; name: string }[] {
  const files: { key: string; name: string }[] = [];
  visit(doc, (node) => {
    const { mediaId, name } = node.attrs ?? {};
    if (node.type === "file" && isMediaId(mediaId) && typeof name === "string" && name) {
      files.push({ key: fileKey(mediaId), name });
    }
  });
  return files;
}

/** Sets attributes of every file attachment, e.g. its name and size from the upload. */
export function updateFiles(doc: JSONContent, attrs: (mediaId: string) => Record<string, unknown>): void {
  visit(doc, (node) => {
    if (node.type === "file" && isMediaId(node.attrs?.mediaId)) {
      node.attrs = { ...node.attrs, ...attrs(node.attrs.mediaId) };
    }
  });
}

function visit(node: JSONContent, fn: (node: JSONContent) => void) {
  fn(node);
  for (const child of node.content ?? []) {
    visit(child, fn);
  }
}

const TEXTBLOCKS = new Set(["paragraph", "codeBlock", "heading", "detailsSummary"]);

/** Plain text for search, embeddings, previews and email subjects. Blocks end up on their own lines. */
export function toPlainText(node: JSONContent): string {
  const text = (function walk(n: JSONContent): string {
    switch (n.type) {
      case "text":
        return n.text ?? "";
      case "hardBreak":
        return "\n";
      case "image":
        return typeof n.attrs?.alt === "string" ? n.attrs.alt : "";
      case "file":
        return typeof n.attrs?.name === "string" ? n.attrs.name : "";
      case "video":
        return isVideo(n.attrs ?? {}) ? videoPageUrl(n.attrs as Parameters<typeof videoPageUrl>[0]) : "";
      // Its file name (a code tab's label) on the line above its code.
      case "codeBlock": {
        const code = (n.content ?? []).map(walk).join("");
        return isCodeFilename(n.attrs?.filename) ? `${n.attrs.filename}\n${code}` : code;
      }
      // Each step numbered ("1. Title"), its body on the lines after.
      case "steps":
        return (n.content ?? []).map((step, i) => `${i + 1}. ${walk(step)}`).join("\n");
      case "stepTitle":
        return (n.content ?? []).map(walk).join("");
      default:
        return (n.content ?? []).map(walk).join(TEXTBLOCKS.has(n.type ?? "") ? "" : "\n");
    }
  })(node);
  return text.replace(/\n{3,}/g, "\n\n").trim();
}

/** What a preview leaves out: media (no text worth reading) and code (it doesn't read as prose). */
const NOT_PROSE = new Set(["image", "file", "video", "codeBlock"]);

/**
 * A preview's text (the changelog's list): the doc's prose as plain text, blocks on their own lines, at most `lines`
 * of them and `max` characters (cut at a word's end), with "…" where it's cut; `cut` says whether it was.
 */
export function excerpt(doc: Doc, max: number, lines = Infinity): { text: string; cut: boolean } {
  const prose = (node: JSONContent): JSONContent => ({
    ...node,
    content: node.content?.filter((child) => !NOT_PROSE.has(child.type ?? "")).map(prose),
  });
  const all = toPlainText(prose(doc)).split("\n");
  let text = all.slice(0, lines).join("\n");
  const cut = all.length > lines || text.length > max;
  if (text.length > max) {
    // At the last word's end that fits, if it's near the limit; otherwise (text without spaces, as Chinese, or one long
    // word) at the limit, never halfway through a character.
    const end = text.slice(0, max + 1).search(/\s\S*$/);
    text = end >= max * 0.8 ? text.slice(0, end) : text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
  }
  return cut ? { text: `${text.replace(/[\s.,;:!?]+$/, "")}…`, cut } : { text, cut };
}

export type Heading = { id: string; text: string; level: 2 | 3 };

/** The id of the article page's own title (its h1), which no heading takes. */
export const ARTICLE_TITLE_ID = "article-title";
/** The id of the line under it (the article's description): with an underscore, which no heading's id has, so headings keep theirs. */
export const ARTICLE_SUMMARY_ID = "article_summary";

/**
 * An article's sections, for "On this page": its top-level headings in order, each with the id
 * RichText gives it (`headingIds`), made from its text ("Getting started" → `getting-started`),
 * with `-2`, `-3` on repeats, and `section-<n>` (its place among the headings) when no letter or
 * digit from a-z and 0-9 is left (non-Latin text). The page title's id is taken
 * already ("Article title" → `article-title-2`).
 */
export function docHeadings(doc: JSONContent): Heading[] {
  const used = new Set<string>([ARTICLE_TITLE_ID]);
  return (doc.content ?? [])
    .filter((node) => node.type === "heading")
    .map((node, i) => {
      const text = toPlainText(node);
      const base =
        text
          .normalize("NFKD")
          .replace(/[̀-ͯ]/g, "")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "") || `section-${i + 1}`;
      let id = base;
      for (let n = 2; used.has(id); n++) {
        id = `${base}-${n}`;
      }
      used.add(id);
      return { id, text, level: node.attrs?.level === 3 ? 3 : 2 };
    });
}

/**
 * A text's sections, as "On this page" lists them and counts them (two or more: it has an outline): its headings that
 * have text. One left empty isn't a section; it has its id all the same, so the others' are the text's own.
 */
export const docSections = (doc: JSONContent): Heading[] => docHeadings(doc).filter((heading) => heading.text.trim());

/** Whether a text has an outline ("On this page" beside it on the portal, and the editor's text column sized for it): two or more sections. */
export const hasOutline = (doc: JSONContent) => docSections(doc).length >= 2;

export type TocEntry = Heading & { children: Heading[] };

/** What a table of contents lists: the headings with text, each h3 under the h2 before it (one before any h2 at the top). */
export function tocEntries(headings: Heading[]): TocEntry[] {
  const entries: TocEntry[] = [];
  for (const heading of headings.filter((h) => h.text.trim())) {
    const parent = entries.at(-1);
    if (heading.level === 3 && parent?.level === 2) {
      parent.children.push(heading);
    } else {
      entries.push({ ...heading, children: [] });
    }
  }
  return entries;
}

/** About 400 tokens: long enough to hold an answer, short enough to match one question well. */
export const MAX_CHUNK_LENGTH = 1500;

export type Chunk = { heading: string; text: string };

/**
 * A document in sections for search and AI answers: each heading starts one,
 * holding the text up to the next heading. Sections longer than MAX_CHUNK_LENGTH
 * are split between blocks (a block longer than that on its own is cut). Always
 * at least one chunk, so an article with only a title can still be found.
 */
export function toChunks(doc: JSONContent): Chunk[] {
  const sections: { heading: string; blocks: string[] }[] = [{ heading: "", blocks: [] }];
  for (const node of doc.content ?? []) {
    const text = toPlainText(node);
    if (node.type === "heading") {
      sections.push({ heading: text, blocks: [] });
    } else if (text) {
      for (let i = 0; i < text.length; i += MAX_CHUNK_LENGTH) {
        sections.at(-1)!.blocks.push(text.slice(i, i + MAX_CHUNK_LENGTH));
      }
    }
  }
  const chunks: Chunk[] = [];
  for (const { heading, blocks } of sections) {
    let text = "";
    for (const block of blocks) {
      if (text && text.length + 2 + block.length > MAX_CHUNK_LENGTH) {
        chunks.push({ heading, text });
        text = "";
      }
      text = text ? `${text}\n\n${block}` : block;
    }
    if (text || heading) {
      chunks.push({ heading, text });
    }
  }
  return chunks.length ? chunks : [{ heading: "", text: "" }];
}

/** The number an ordered list starts at, as readers see it: a stored start that isn't a whole number above 1 counts from 1. */
export function listStart(list: JSONContent): number {
  const start = Number(list.attrs?.start);
  return Number.isInteger(start) && start > 1 ? start : 1;
}

/** Whether there's nothing in it (no text, images, videos or files), e.g. an untouched editor. */
export function isEmptyDoc(doc: JSONContent): boolean {
  let embeds = false;
  visit(doc, (node) => {
    embeds ||= node.type === "image" || node.type === "video" || node.type === "file";
  });
  return !embeds && toPlainText(doc) === "";
}

/** Plain text as a document: blank lines start paragraphs, single newlines become line breaks. */
export function fromPlainText(text: string): Doc {
  const paragraphs = text
    .replace(/\r\n?/g, "\n")
    .trim()
    .split(/\n{2,}/)
    .filter((p) => p.trim() !== "");
  return {
    type: "doc",
    content: paragraphs.length
      ? paragraphs.map((p) => ({
          type: "paragraph",
          content: p
            .split("\n")
            .flatMap((line, i) => [
              ...(i > 0 ? [{ type: "hardBreak" }] : []),
              ...(line ? [{ type: "text", text: line }] : []),
            ]),
        }))
      : [{ type: "paragraph" }],
  };
}
