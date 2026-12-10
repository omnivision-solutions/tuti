import type { ClipboardEvent, KeyboardEvent } from "react";

/** A change to a text box's value: `text` in place of what's from `from` to `to`. */
type Edit = { from: number; to: number; text: string };

/** A list line's start: its indent, then "- ", "* " or "• ", or "1. " / "1) " (lib/message-lists.ts reads them back). */
const MARKER = /^(\s*)(?:([-*•])|(\d{1,3})([.)]))(\s+)/;

/**
 * Enter with the caret on a list line (plain-text messages, lib/message-lists.ts): the next line starts the next item,
 * the same bullet or the next number; on an item still empty, the marker goes instead, ending the list. Null anywhere
 * else, so Enter is a line break. Later numbers aren't changed: a message shows them as written.
 */
export function enterInList(value: string, start: number, end: number): Edit | null {
  if (start !== end) {
    return null;
  }
  const lineStart = value.lastIndexOf("\n", start - 1) + 1;
  const marker = MARKER.exec(value.slice(lineStart, start));
  if (!marker) {
    return null;
  }
  const lineEnd = value.indexOf("\n", start);
  if (lineStart + marker[0].length === start && value.slice(start, lineEnd === -1 ? undefined : lineEnd).trim() === "") {
    return { from: lineStart, to: start, text: "" };
  }
  const [, indent, bullet, number, delimiter, space] = marker;
  return { from: start, to: start, text: `\n${indent}${bullet ?? `${Number(number) + 1}${delimiter}`}${space}` };
}

/**
 * Copied HTML with a list in it (a document, a web page) as a message's plain text: each item on its own line after "- "
 * or its number (indented under its parent item), paragraphs on lines of their own. Null without a list: the browser
 * pastes it as it would.
 */
export function pastedText(html: string): string | null {
  const doc = new DOMParser().parseFromString(html, "text/html");
  if (!doc.body.querySelector("li")) {
    return null;
  }
  let out = "";
  // Right after an item's marker, a paragraph inside the item (as Google Docs copies them) stays on the marker's line.
  let itemStart = false;
  const newLine = () => {
    if (out !== "" && !out.endsWith("\n") && !itemStart) {
      out += "\n";
    }
  };
  const walk = (node: Node, depth: number) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? "").replace(/\s+/g, " ");
      const kept = out === "" || out.endsWith("\n") || itemStart ? text.trimStart() : text;
      if (kept !== "") {
        out += kept;
        itemStart = false;
      }
      return;
    }
    if (!(node instanceof Element) || ["SCRIPT", "STYLE", "TEMPLATE"].includes(node.tagName)) {
      return;
    }
    if (node.tagName === "BR") {
      out += "\n";
      itemStart = false;
      return;
    }
    const block = /^(?:P|DIV|H[1-6]|UL|OL|LI|BLOCKQUOTE|PRE|TABLE|TR|SECTION|ARTICLE)$/.test(node.tagName);
    if (block) {
      newLine();
    }
    if (node.tagName === "LI") {
      const list = node.parentElement;
      const number = list instanceof HTMLOListElement ? list.start + [...list.children].filter((item) => item.tagName === "LI").indexOf(node) : null;
      out += `${"   ".repeat(Math.max(depth - 1, 0))}${number === null ? "- " : `${number}. `}`;
      itemStart = true;
    }
    const inner = node.tagName === "UL" || node.tagName === "OL" ? depth + 1 : depth;
    for (const child of node.childNodes) {
      walk(child, inner);
    }
    if (block) {
      newLine();
    }
  };
  walk(doc.body, 0);
  return out
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** `edit` made as typing would: the box's undo takes it back, and React hears it as a change. */
function apply(box: HTMLTextAreaElement, { from, to, text }: Edit) {
  box.setSelectionRange(from, to);
  // ponytail: execCommand is deprecated but the only way an edit joins the box's undo; setRangeText where it's gone.
  if (!document.execCommand(text === "" ? "delete" : "insertText", false, text)) {
    box.setRangeText(text, from, to, "end");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

/** A message box's Enter on a list line (enterInList). Shift+Enter stays a plain line break; ⌘/Ctrl+Enter is the box's own. */
export function listKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
  const box = event.currentTarget;
  if (event.key !== "Enter" || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing || event.defaultPrevented || box.readOnly) {
    return;
  }
  const edit = enterInList(box.value, box.selectionStart, box.selectionEnd);
  if (edit) {
    event.preventDefault();
    apply(box, edit);
  }
}

/** A message box's paste of a copied list (pastedText). */
export function listPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
  const box = event.currentTarget;
  const html = event.clipboardData.getData("text/html");
  const text = html && !box.readOnly ? pastedText(html) : null;
  if (text) {
    event.preventDefault();
    apply(box, { from: box.selectionStart, to: box.selectionEnd, text });
  }
}
