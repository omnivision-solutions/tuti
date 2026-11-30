import { type Doc, fromPlainText } from "@tuti/content";

/** What to render: the stored document, or one made from the plain text of rows from before rich text. */
export function displayDoc(row: { content: unknown; body: string }): Doc {
  return (row.content as Doc | null) ?? fromPlainText(row.body);
}
