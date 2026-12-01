import { fromPlainText } from "@tuti/content";
import { describe, expect, it } from "vitest";

import { splitLead } from "./api-reference-markdown";

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

describe("an operation's lead", () => {
  it("is its description's first sentence, the rest below it", () => {
    expect(splitLead(fromPlainText("Add a reference to the docs. A spec that can't be read is refused.\n\nNeeds a key."), "Create a reference")).toEqual({
      lead: "Add a reference to the docs.",
      rest: { type: "doc", content: [paragraph("A spec that can't be read is refused."), paragraph("Needs a key.")] },
    });
    expect(splitLead(fromPlainText("Lists the posts."), "List posts")).toEqual({ lead: "Lists the posts.", rest: { type: "doc", content: [] } });
  });

  it("is nothing when it would repeat the title, or the description opens with marks a cut would break", () => {
    const same = fromPlainText("Create a post. With a title.");
    expect(splitLead(same, "Create a post")).toEqual({ lead: null, rest: same });
    const bold = { type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", marks: [{ type: "bold" }], text: "Reads. A post." }] }] };
    expect(splitLead(bold, "Get a post")).toEqual({ lead: null, rest: bold });
    const list = { type: "doc" as const, content: [{ type: "bulletList", content: [] }] };
    expect(splitLead(list, "Get a post").lead).toBeNull();
  });

  it("is nothing when the first cut may not end a sentence: after an abbreviation, or at a colon", () => {
    for (const text of ["Lists posts, e.g. Ideas or Bugs, newest first.", "Calls the U.S. Census API.", "Sorts by votes, etc. Then by date.", "Compares A vs. B. Then more.", "Filters by:\n\nstatus"]) {
      const doc = fromPlainText(text);
      expect(splitLead(doc, "List posts"), text).toEqual({ lead: null, rest: doc });
    }
  });

  it("keeps a lead whose last word has a letter outside ASCII (a word start is a letter's, not \\b's), and catches such a one-letter abbreviation", () => {
    for (const [text, lead] of [
      ["Crea una publicación. Más texto.", "Crea una publicación."],
      ["Liefert die Größe. Mehr.", "Liefert die Größe."],
      ["Crée une entrée. Plus.", "Crée une entrée."],
    ]) {
      expect(splitLead(fromPlainText(text), "List posts").lead, text).toBe(lead);
    }
    const abbreviated = fromPlainText("Von Ö. Müller geschrieben.");
    expect(splitLead(abbreviated, "List posts")).toEqual({ lead: null, rest: abbreviated });
  });
});
