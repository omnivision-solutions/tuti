import { Fragment } from "react";

import { linkParts } from "@/lib/message-links";
import { messageParts } from "@/lib/message-lists";

/**
 * A message's text with its web addresses as links, in a new tab, and its "- " and "1. " lines as lists
 * (lib/message-lists.ts); `ugc` for what customers wrote. Block content: put it in a div, not a p.
 */
export function MessageText({ text, ugc }: { text: string; ugc: boolean }) {
  const linked = (text: string) =>
    linkParts(text).map((part, i) =>
      i % 2 === 1 ? (
        <a key={i} href={part} target="_blank" rel={ugc ? "noopener noreferrer nofollow ugc" : "noopener noreferrer"} className="underline underline-offset-4">
          {part}
        </a>
      ) : (
        <Fragment key={i}>{part}</Fragment>
      ),
    );
  return messageParts(text).map((part, i) => {
    if ("text" in part) {
      return <Fragment key={i}>{linked(part.text)}</Fragment>;
    }
    const List = part.ordered ? "ol" : "ul";
    return (
      <List key={i} start={part.ordered && part.start !== 1 ? part.start : undefined} className={part.ordered ? "list-decimal pl-5" : "list-disc pl-5"}>
        {part.items.map((item, j) => (
          <li key={j}>{linked(item)}</li>
        ))}
      </List>
    );
  });
}
