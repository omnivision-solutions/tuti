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
