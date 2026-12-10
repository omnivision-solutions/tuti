/** A part of a message: its text as written, or a run of its list lines. */
export type MessagePart = { text: string } | { ordered: boolean; start: number; items: string[] };

const ITEM = /^\s*(?:([-*•])|(\d{1,3})[.)])\s+(\S.*)$/;

/**
 * A plain-text message (an Inbox or widget message) split into its text and its lists: two or more lines in a row that
 * start "- ", "* " or "• " (bullets) or "1. " / "1) " (numbered, from the first's number) are a list. A lone one stays
 * text ("- Sam" under a message). Each line break stays with the line it ends, so text before a list ends with one
 * (shown as written: a blank line before the list stays) and a list takes its last line's.
 */
export function messageParts(text: string): MessagePart[] {
  const lines = text.split(/\r?\n/);
  const parts: MessagePart[] = [];
  let from = 0;
  for (let at = 0; at < lines.length; ) {
    const first = ITEM.exec(lines[at]!);
    let end = at + 1;
    for (let next; first && (next = ITEM.exec(lines[end] ?? "")) && !next[1] === !first[1]; ) {
      end++;
    }
    if (!first || end - at < 2) {
      at++;
      continue;
    }
    if (at > from) {
      parts.push({ text: `${lines.slice(from, at).join("\n")}\n` });
    }
    parts.push({ ordered: !first[1], start: Number(first[2] ?? 1), items: lines.slice(at, end).map((line) => ITEM.exec(line)![3]!) });
    at = from = end;
  }
  if (from < lines.length) {
    parts.push({ text: lines.slice(from).join("\n") });
  }
  return parts;
}
