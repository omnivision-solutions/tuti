import { type Doc, fromPlainText, toPlainText } from "@tuti/content";
import { htmlToContent } from "@tuti/content/html";
import { specHtml } from "@tuti/shared/api-reference";
import { cache } from "react";

/** A line with none of Markdown's marks: no address or email Markdown would link, and no two spaces at its end (a line break). */
const PLAIN = /^(?![ \t]*(?:[-+]|\d+[.)])[ \t]|[ \t]*-{3,}[ \t]*$| {4}|\t|.*(?::\/\/|www\.|@| {2,}\r?$))[^\\`*_[\]<>#|~&=]*$/;

/**
 * A spec's Markdown (a description) as content for RichText. A spec is untrusted: its Markdown becomes
 * HTML, which goes through the converter imports use (scripts, styles and attributes dropped, links kept
 * only when safe, images left out), and RichText renders the result as elements, never as markup.
 */
export const markdownDoc = cache(async (text: string): Promise<Doc> => {
  // Most parameters' descriptions are a plain sentence: no parser for those. As Markdown reads them: a blank line
  // between paragraphs, and a line the spec wrapped is the same paragraph going on.
  if (text.split("\n").every((line) => PLAIN.test(line))) {
    const paragraphs = text.split(/\n\s*\n/).map((paragraph) => paragraph.trim().split(/\s*\n\s*/).join(" "));
    return fromPlainText(paragraphs.join("\n\n"));
  }
  const content = await htmlToContent("article", specHtml(text));
  return "error" in content ? fromPlainText(text) : content.doc;
});

/** A spec's Markdown as plain words, its first line only: a card's, a search listing's or llms.txt's description. */
export async function firstLine(text: string | undefined): Promise<string> {
  return text?.trim() ? (toPlainText(await markdownDoc(text)).split("\n").find((line) => line.trim()) ?? "").trim() : "";
}

/**
 * An operation's description as its page shows it: its first sentence as the lead under the title, and the rest. Only
 * when it opens with a paragraph of plain words (a sentence cut out of bold or a link would break it), never the
 * title again, and never a cut that may not end a sentence (after an abbreviation, or at a colon): then no lead, and
 * all of it is the rest. `lang`: the description's, for where its sentences end.
 */
export function splitLead(doc: Doc, title: string, lang?: string): { lead: string | null; rest: Doc } {
  const [first, ...others] = doc.content ?? [];
  const only = first?.type === "paragraph" && first.content?.length === 1 ? first.content[0] : undefined;
  if (only?.type !== "text" || only.marks?.length || !only.text) {
    return { lead: null, rest: doc };
  }
  const [sentence = "", ...after] = Array.from(new Intl.Segmenter(lang, { granularity: "sentence" }).segment(only.text), (part) => part.segment);
  const words = (text: string) => text.trim().replace(/[.!?。]+$/, "").toLowerCase();
  // The segmenter knows no abbreviations: a cut after "e.g." or "U.S.", or one that doesn't end a sentence ("Filters by:"), is no lead.
  const cutWrong = !/[.!?。]\s*$/u.test(sentence) || /((?<![\p{L}\p{N}])\p{L}\.(\p{L}\.)*|(?<![\p{L}\p{N}])(?:e\.g|i\.e|etc|vs)\.)\s*$/iu.test(sentence);
  if (cutWrong || words(sentence) === words(title)) {
    return { lead: null, rest: doc };
  }
  const tail = after.join("").trim();
  return { lead: sentence.trim(), rest: { ...doc, content: [...(tail ? [{ type: "paragraph", content: [{ type: "text", text: tail }] }] : []), ...others] } };
}
