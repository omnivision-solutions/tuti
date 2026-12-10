import type { ClipboardEvent, KeyboardEvent } from "react";

/** A change to a text box's value: `text` in place of what's from `from` to `to`. */
type Edit = { from: number; to: number; text: string };

/** Where the line `at` is on starts (lastIndexOf takes -1 as 0, which would find a newline at the very start). */
const lineStartAt = (value: string, at: number) => (at === 0 ? 0 : value.lastIndexOf("\n", at - 1) + 1);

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
  const lineStart = lineStartAt(value, start);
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
 * ⌘/Ctrl+Shift+8 (bullets) or 7 (numbers), as in other support inboxes: the lines the caret or the selection is on
 * become a list of that kind ("- ", or numbered from 1), or, already all one, plain lines again. Blank lines in a
 * selection stay blank.
 */
export function toggleList(value: string, start: number, end: number, ordered: boolean): Edit {
  const from = lineStartAt(value, start);
  // A selection ending at a line's start (three whole lines selected) leaves that line out.
  const last = end > start && value[end - 1] === "\n" ? end - 1 : end;
  const lineEnd = value.indexOf("\n", last);
  const to = lineEnd === -1 ? value.length : lineEnd;
  const lines = value.slice(from, to).split("\n");
  const filled = lines.filter((line) => line.trim() !== "");
  const off = filled.length > 0 && filled.every((line) => MARKER.exec(line)?.[ordered ? 3 : 2] !== undefined);
  let number = 0;
  const text = lines
    .map((line) => {
      const bare = line.replace(MARKER, "$1");
      if (off || (line.trim() === "" && lines.length > 1)) {
        return off ? bare : line;
      }
      const [, indent, words] = /^(\s*)(.*)$/.exec(bare)!;
      return `${indent}${ordered ? `${++number}. ` : "- "}${words}`;
    })
    .join("\n");
  return { from, to, text };
}

/**
 * Copied HTML with a list in it (a document, a web page) as a message's plain text: each item on its own line after "- "
 * or its number (indented under its parent item), paragraphs on lines of their own, code blocks' lines kept, a table's
 * cells apart. Null without a list: the browser pastes it as it would.
 */
export function pastedText(html: string): string | null {
  const doc = new DOMParser().parseFromString(html, "text/html");
  if (!doc.body.querySelector("li")) {
    return null;
  }
  let out = "";
  // Right after an item's marker, a paragraph inside the item (as Google Docs copies them) stays on the marker's line.
  let itemStart = false;
  let marker = "";
  // Each numbered list's latest number.
  const counts = new Map<Element, number>();
  // An item with no words of its own (empty, or only a list inside) loses its marker rather than standing alone.
  const dropMarker = () => {
    if (itemStart) {
      out = out.slice(0, -marker.length);
      itemStart = false;
    }
  };
  const newLine = () => {
    if (out !== "" && !out.endsWith("\n") && !itemStart) {
      out += "\n";
    }
  };
  const walk = (node: Node, depth: number, pre: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = pre ? (node.textContent ?? "") : (node.textContent ?? "").replace(/\s+/g, " ");
      const kept = !pre && (out === "" || out.endsWith("\n") || itemStart) ? text.trimStart() : text;
      if (kept !== "") {
        out += kept;
        itemStart = false;
      }
      return;
    }
    if (!(node instanceof Element) || ["SCRIPT", "STYLE", "TEMPLATE"].includes(node.tagName)) {
      return;
    }
    // An item's own line break is an empty item's (as editors write one): the item's end drops its marker.
    if (node.tagName === "BR") {
      if (!itemStart) {
        out += "\n";
      }
      return;
    }
    const block = /^(?:P|DIV|H[1-6]|UL|OL|LI|BLOCKQUOTE|PRE|TABLE|TR|SECTION|ARTICLE)$/.test(node.tagName);
    if (node.tagName === "UL" || node.tagName === "OL") {
      dropMarker();
    }
    if (block) {
      newLine();
    }
    if ((node.tagName === "TD" || node.tagName === "TH") && out !== "" && !out.endsWith("\n") && !itemStart) {
      out += " ";
    }
    if (node.tagName === "LI") {
      const list = node.parentElement;
      let number: number | null = null;
      // As HTML numbers them: from the list's start (a reversed one's from its item count, down), an item's own `value`
      // restarting the count.
      if (list instanceof HTMLOListElement) {
        const own = Number.parseInt(node.getAttribute("value") ?? "", 10);
        const first = list.hasAttribute("start") ? list.start : list.reversed ? [...list.children].filter((item) => item.tagName === "LI").length : 1;
        const last = counts.get(list);
        number = Number.isFinite(own) ? own : last === undefined ? first : last + (list.reversed ? -1 : 1);
        counts.set(list, number);
      }
      marker = `${"   ".repeat(Math.max(depth - 1, 0))}${number === null ? "- " : `${number}. `}`;
      out += marker;
      itemStart = true;
    }
    const inner = node.tagName === "UL" || node.tagName === "OL" ? depth + 1 : depth;
    for (const child of node.childNodes) {
      walk(child, inner, pre || node.tagName === "PRE");
    }
    if (node.tagName === "LI") {
      dropMarker();
    }
    if (block) {
      newLine();
    }
  };
  walk(doc.body, 0, false);
  return out
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** `text` pasted over `start`–`end` on lines of its own: a list after words on the same line wouldn't be a list. */
export function pasteOnOwnLines(value: string, start: number, end: number, text: string): Edit {
  const before = start === 0 || value[start - 1] === "\n" ? "" : "\n";
  const after = end === value.length || value[end] === "\n" ? "" : "\n";
  return { from: start, to: end, text: `${before}${text}${after}` };
}

/** `edit` made as typing would: the box's undo takes it back, and React hears it as a change. */
function apply(box: HTMLTextAreaElement, { from, to, text }: Edit) {
  box.setSelectionRange(from, to);
  // ponytail: execCommand is deprecated but the only way an edit joins the box's undo; setRangeText where it's gone.
  if (!(typeof document.execCommand === "function" && document.execCommand(text === "" ? "delete" : "insertText", false, text))) {
    box.setRangeText(text, from, to, "end");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

/**
 * A message box's list keys: Enter on a list line (enterInList), ⌘/Ctrl+Shift+8 and 7 (toggleList). Shift+Enter stays a
 * plain line break; ⌘/Ctrl+Enter is the box's own.
 */
export function listKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
  const box = event.currentTarget;
  if ((event.code === "Digit8" || event.code === "Digit7") && event.shiftKey && (event.metaKey || event.ctrlKey) && !event.altKey && !box.readOnly) {
    event.preventDefault();
    const caret = box.selectionStart === box.selectionEnd;
    const edit = toggleList(box.value, box.selectionStart, box.selectionEnd, event.code === "Digit7");
    apply(box, edit);
    // Selected lines stay selected, so the same keys again (or the other kind) act on all of them; a caret stays a caret,
    // at the line's end, to type the item.
    const end = edit.from + edit.text.length;
    box.setSelectionRange(caret ? end : edit.from, end);
    return;
  }
  // keyCode 229: Safari's Enter that confirms an input method's word comes after compositionend, isComposing false.
  if (event.key !== "Enter" || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing || event.keyCode === 229 || event.defaultPrevented || box.readOnly) {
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
    apply(box, pasteOnOwnLines(box.value, box.selectionStart, box.selectionEnd, text));
  }
}
