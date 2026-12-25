import { expect, test } from "vitest";

import type { Doc } from "./document";
import { glossaryProblems, segmentOfText, segmentsOf, termMatcher, termsUsed, translateDoc, translateText } from "./translate";

const link = { type: "link", attrs: { href: "https://example.com/billing", target: "_blank" } };
const doc: Doc = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2, id: "h" }, content: [{ type: "text", text: "Import events" }] },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Click " },
        { type: "text", text: "Save", marks: [{ type: "bold" }] },
        { type: "text", text: " or run " },
        { type: "text", text: "tuti sync", marks: [{ type: "code" }] },
        { type: "text", text: ", then read " },
        { type: "text", text: "the billing ", marks: [link] },
        { type: "text", text: "guide", marks: [link, { type: "italic" }] },
        { type: "text", text: " & more." },
      ],
    },
    { type: "codeBlock", attrs: { language: "sh" }, content: [{ type: "text", text: "echo hello" }] },
    { type: "image", attrs: { mediaId: "m1", alt: "The Save button", w: 10, h: 10 } },
    { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "First" }] }] }] },
    { type: "paragraph", content: [{ type: "text", text: "npm i", marks: [{ type: "code" }] }] },
  ],
};

test("a document's text becomes tagged segments; code, code blocks and text without words aren't sent", () => {
  expect(segmentsOf(doc).segments).toEqual([
    { id: "1", text: "Import events" },
    { id: "2", text: "Click <b1>Save</b1> or run <x2/>, then read <a3>the billing <i4>guide</i4></a3> &amp; more." },
    { id: "3", text: "The Save button" },
    { id: "4", text: "First" },
  ]);
});

test("a translation keeps every block, attribute and mark; tags may move to fit the word order", () => {
  const { apply } = segmentsOf(doc);
  const { doc: out, problems } = apply({
    "1": "Termine importieren",
    "2": "Lies <a3>die <i4>Anleitung</i4> zur Abrechnung</a3>, nachdem du <b1>Speichern</b1> klickst oder <x2/> ausführst &amp; mehr.",
    "3": "Die Schaltfläche Speichern",
    "4": "Erstens",
  });
  expect(problems).toEqual([]);
  expect(out.content![0]).toEqual({ type: "heading", attrs: { level: 2, id: "h" }, content: [{ type: "text", text: "Termine importieren" }] });
  expect(out.content![1]!.content).toEqual([
    { type: "text", text: "Lies " },
    { type: "text", text: "die ", marks: [link] },
    { type: "text", text: "Anleitung", marks: [link, { type: "italic" }] },
    { type: "text", text: " zur Abrechnung", marks: [link] },
    { type: "text", text: ", nachdem du " },
    { type: "text", text: "Speichern", marks: [{ type: "bold" }] },
    { type: "text", text: " klickst oder " },
    { type: "text", text: "tuti sync", marks: [{ type: "code" }] },
    { type: "text", text: " ausführst & mehr." },
  ]);
  expect(out.content![2]).toEqual(doc.content![2]);
  expect(out.content![3]!.attrs).toEqual({ mediaId: "m1", alt: "Die Schaltfläche Speichern", w: 10, h: 10 });
  expect(out.content![5]).toEqual(doc.content![5]);
  // The source is untouched.
  expect(doc.content![0]!.content![0]!.text).toBe("Import events");
});

test.each([
  ["a tag dropped", "Klicke Speichern oder <x2/>, <a3>die <i4>Anleitung</i4></a3>.", "<b1> is missing"],
  ["a placeholder dropped", "Klicke <b1>Speichern</b1>, <a3>die <i4>Anleitung</i4></a3>.", "placeholder <x2/> is missing"],
  ["tags crossed", "<b1>Klicke <a3>Speichern</b1> <i4>x</i4></a3> <x2/>", "</b1> closes a tag that isn't the innermost open one"],
  ["a tag emptied", "<b1></b1> <x2/> <a3>die <i4>Anleitung</i4></a3>", "<b1> is empty"],
  ["a tag repeated", "<b1>a</b1><b1>b</b1> <x2/> <a3>die <i4>Anleitung</i4></a3>", "<b1> is unknown or repeated"],
  ["a tag made up", "<b1>a</b1> <x2/> <a3>die <i4>Anleitung</i4></a3> <script>", "it has a tag that isn't in the source"],
])("%s keeps the source text and says why", (_, translated, reason) => {
  const { apply } = segmentsOf(doc);
  const { doc: out, problems } = apply({ "2": translated });
  expect(problems).toContainEqual({ id: "2", reason });
  expect(out.content![1]).toEqual(doc.content![1]);
});

test("glossary terms must come out as set, as whole words, and in scripts without spaces", () => {
  const glossary = [{ term: "Autopilot" }, { term: "board", translation: "Board" }, { term: "ボード" }];
  expect(glossaryProblems("Autopilot moves the <b1>board</b1>", "Der Autopilot verschiebt das <b1>Brett</b1>", glossary)).toEqual(['"board" must be translated as "Board"']);
  expect(glossaryProblems("Autopilots", "Autopiloten", glossary)).toEqual([]);
  expect(glossaryProblems("ボードを開く", "Open the panel", glossary)).toEqual(['"ボード" must stay "ボード"']);
});

test("plain text keeps its line breaks, links, addresses and code exactly", () => {
  const text = "Hi, the export at https://acme.com/export?id=4 fails.\nRun `tuti sync` or mail e2e-ops@example.com.";
  const { segment, apply } = segmentOfText(text);
  expect(segment.text).toBe("Hi, the export at <x1/> fails.<br/>Run <x2/> or mail <x3/>.");
  expect(apply("Hallo, der Export unter <x1/> schlägt fehl.<br/>Führe <x2/> aus oder schreib an <x3/>.")).toBe(
    "Hallo, der Export unter https://acme.com/export?id=4 schlägt fehl.\nFühre `tuti sync` aus oder schreib an e2e-ops@example.com.",
  );
  expect(apply("Hallo <x1/>.")).toEqual({ id: "1", reason: "a placeholder is missing" });
});

test("only segments the memory doesn't have are sent; a broken reply is asked again once with the reason", async () => {
  const asked: string[] = [];
  const replies = [
    JSON.stringify({ segments: { "2": "Klicke Speichern <x2/> <a3>die <i4>Anleitung</i4></a3>", "3": "Bild", "4": "Erstens" } }),
    JSON.stringify({ segments: { "2": "Klicke <b1>Speichern</b1> <x2/> <a3>die <i4>Anleitung</i4></a3>" } }),
  ];
  const result = await translateDoc(doc, {
    to: "de",
    memory: { "Import events": "Termine importieren" },
    ask: async (_, user) => {
      asked.push(user);
      return replies.shift()!;
    },
  });
  expect(asked).toHaveLength(2);
  expect(asked[0]).not.toContain("Import events");
  expect(asked[1]).toContain("- 2: its tags, placeholders and line breaks don't match the source's");
  expect(result.problems).toEqual([]);
  expect(result.doc.content![0]!.content![0]!.text).toBe("Termine importieren");
  expect(result.memory["Import events"]).toBe("Termine importieren");
  expect(Object.keys(result.memory)).toHaveLength(4);
});

test("a message's language comes back with its translation", async () => {
  const out = await translateText("Hola, no puedo entrar", { to: "en", ask: async () => '```json\n{"language": "es", "segments": {"1": "Hi, I can\'t sign in"}}\n```' });
  expect(out).toEqual({ text: "Hi, I can't sign in", detected: "es" });
});

test("a translated glossary term may be inflected", () => {
  expect(glossaryProblems("Open the board", "Otwórz ustawienia tablicy", [{ term: "board", translation: "tablica" }])).toEqual([]);
});

test("a segment left in the source language is asked again", async () => {
  const one: Doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Readers vote on posts they like." }] }] };
  const replies = ['{"segments": {"1": "Readers vote on posts they like."}}', '{"segments": {"1": "Leser stimmen für Beiträge ab."}}'];
  const asked: string[] = [];
  const out = await translateDoc(one, { from: "English", to: "German", ask: async (_, user) => (asked.push(user), replies.shift()!) });
  expect(asked[1]).toContain("- 1: it isn't translated");
  expect(out.doc.content![0]!.content![0]!.text).toBe("Leser stimmen für Beiträge ab.");
});

test("crossed tags are asked again, and a translation that can't go back in is never remembered", async () => {
  const one: Doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Click " }, { type: "text", text: "Save", marks: [{ type: "bold" }] }, { type: "text", text: " to keep " }, { type: "text", text: "it", marks: [{ type: "italic" }] }] }] };
  const crossed = '{"segments": {"1": "Klicke <b1>Speichern <i2>es</b1></i2>"}}';
  const asked: string[] = [];
  const out = await translateDoc(one, { from: "English", to: "German", ask: async (_, user) => (asked.push(user), crossed) });
  expect(asked).toHaveLength(2);
  expect(asked[1]).toContain("closes a tag that isn't the innermost open one");
  expect(out.problems).toHaveLength(1);
  expect(out.memory).toEqual({});
  expect(out.doc).toEqual(one);
});

test("segments go in order, in batches of at most batchChars, and so do their retries", async () => {
  const many: Doc = { type: "doc", content: ["Alpha one two three", "Bravo one two three", "Charlie one two three", "Delta one two three"].map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })) };
  const asked: string[][] = [];
  await translateDoc(many, {
    from: "English",
    to: "German",
    batchChars: 40,
    ask: async (_, user) => {
      const ids = Object.keys(JSON.parse(user.split("\n\n")[0]!) as object);
      asked.push(ids);
      // The first pass leaves every segment untranslated, so all are asked again.
      return JSON.stringify({ segments: Object.fromEntries(ids.map((id) => [id, asked.length <= 2 ? ["Alpha one two three", "Bravo one two three", "Charlie one two three", "Delta one two three"][Number(id) - 1] : `Übersetzt ${id}`])) });
    },
  });
  expect(asked).toEqual([
    ["1", "2"],
    ["3", "4"],
    ["1", "2"],
    ["3", "4"],
  ]);
});

test("what a placeholder stands for goes back exactly, escaped characters and all", () => {
  const { segment, apply } = segmentOfText("See https://x.com/?a=1&amp;b=2 and `&lt;br&gt;` & more");
  expect(segment.text).toBe("See <x1/> and <x2/> &amp; more");
  expect(apply("Siehe <x1/> und <x2/> &amp; mehr")).toBe("Siehe https://x.com/?a=1&amp;b=2 und `&lt;br&gt;` & mehr");
});

test("a word that only starts with a glossary term doesn't use it", () => {
  expect(glossaryProblems("Postpone the release", "Verschiebe die Veröffentlichung", [{ term: "Post", translation: "Beitrag" }])).toEqual([]);
  expect(glossaryProblems("Merge two posts", "Zwei Einträge zusammenführen", [{ term: "Post", translation: "Beitrag" }])).toEqual(['"Post" must be translated as "Beitrag"']);
});

test("a remembered translation that breaks a glossary term added since is sent again", async () => {
  const one: Doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Open the board" }] }] };
  const asked: string[] = [];
  const out = await translateDoc(one, {
    from: "English",
    to: "German",
    glossary: [{ term: "board", translation: "Board" }],
    memory: { "Open the board": "Öffne das Brett" },
    ask: async (_, user) => (asked.push(user), '{"segments": {"1": "Öffne das Board"}}'),
  });
  expect(asked).toHaveLength(1);
  expect(out.memory["Open the board"]).toBe("Öffne das Board");
});

test("a remembered translation with a glossary term's old word (the term changed since) is sent again", async () => {
  // A paragraph back in the source after the glossary changed: its remembered translation, made with Tafel, isn't reused.
  const one: Doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Make a Board for ideas" }] }] };
  const asked: string[] = [];
  const out = await translateDoc(one, {
    from: "English",
    to: "German",
    glossary: [{ term: "Board", translation: "Brett" }],
    memory: { "Make a Board for ideas": "Erstelle eine Tafel für Ideen" },
    ask: async (_, user) => (asked.push(user), '{"segments": {"1": "Erstelle ein Brett für Ideen"}}'),
  });
  expect(asked).toHaveLength(1);
  expect(out.memory["Make a Board for ideas"]).toBe("Erstelle ein Brett für Ideen");
});

test("an image's description translated past the length limit is asked again", () => {
  const { check } = segmentsOf({ type: "doc", content: [{ type: "image", attrs: { mediaId: "m", alt: "A long description", w: 1, h: 1 } }] });
  expect(check("1", "x".repeat(301))).toBe("an image's description must be at most 300 characters");
  expect(check("1", "Eine lange Beschreibung")).toBeNull();
});

test("two tags joined into one word aren't empty", () => {
  const { check } = segmentsOf({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Export", marks: [{ type: "bold" }] }, { type: "text", text: " " }, { type: "text", text: "settings", marks: [{ type: "bold" }] }] }] });
  expect(check("1", "<b1>Export</b1><b2>einstellungen</b2>")).toBeNull();
});

test("a dropped line break is asked again; text left as it was is taken the second time", async () => {
  const one: Doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Votes are added up." }, { type: "hardBreak" }, { type: "text", text: "Comments are kept." }] }, { type: "paragraph", content: [{ type: "text", text: "Slack, GitHub, Linear and Jira" }] }] };
  const replies = [
    '{"segments": {"1": "Stimmen werden addiert. Kommentare bleiben.", "2": "Slack, GitHub, Linear and Jira"}}',
    '{"segments": {"1": "Stimmen werden addiert.<br/>Kommentare bleiben.", "2": "Slack, GitHub, Linear and Jira"}}',
  ];
  const asked: string[] = [];
  const out = await translateDoc(one, { from: "English", to: "German", ask: async (_, user) => (asked.push(user), replies.shift()!) });
  expect(asked[1]).toContain("- 1: its tags, placeholders and line breaks don't match the source's");
  expect(out.problems).toEqual([]);
  expect(out.memory["Slack, GitHub, Linear and Jira"]).toBe("Slack, GitHub, Linear and Jira");
});

test("a name kept as it is must come out whole, and formatting doesn't split a glossary phrase", () => {
  expect(glossaryProblems("Autopilot ships it", "Autopista lo publica", [{ term: "Autopilot" }])).toEqual(['"Autopilot" must stay "Autopilot"']);
  expect(glossaryProblems("Open the <b1>billing</b1> guide", "Öffne die Anleitung", [{ term: "billing guide", translation: "Abrechnungsanleitung" }])).toEqual(['"billing guide" must be translated as "Abrechnungsanleitung"']);
});

test("a kept name may follow a Japanese or Chinese character, not a Latin letter", () => {
  const tuti = [{ term: "Tuti" }];
  expect(glossaryProblems("This is Tuti's address", "これはTutiのアドレスです", tuti)).toEqual([]);
  expect(glossaryProblems("Sign in to Tuti", "在Tuti中登录", tuti)).toEqual([]);
  expect(glossaryProblems("My Tuti", "meintuti", tuti)).toEqual(['"Tuti" must stay "Tuti"']);
  expect(glossaryProblems("This Post", "このcompost", [{ term: "Post" }])).toEqual(['"Post" must stay "Post"']);
});

test("line breaks are checked by the document and plain text checks themselves", () => {
  const { check } = segmentsOf({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "One line here" }, { type: "hardBreak" }, { type: "text", text: "Another line" }] }] });
  expect(check("1", "Eine Zeile, noch eine")).toBe("its line breaks don't match the source's");
  expect(segmentOfText("Hi\nthere").apply("Hallo")).toEqual({ id: "1", reason: "its line breaks don't match the source's" });
});

test("entities a model writes by imitation come back as characters", () => {
  const { apply } = segmentOfText("Say hi");
  expect(apply("Sag &quot;Hallo&quot; &amp; l&#39;ami&nbsp;&#x263A;")).toBe('Sag "Hallo" & l\'ami ☺');
});

test("a provider that doesn't answer is reported, not taken for a bad translation", async () => {
  const one: Doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Readers vote on posts they like." }] }] };
  const out = await translateDoc(one, { from: "English", to: "German", ask: async () => Promise.reject(new Error("429 rate limited")) });
  expect(out.providerError).toBe("429 rate limited");
  expect(out.doc).toEqual(one);
});

test("at most 4 requests run at once", async () => {
  const many: Doc = { type: "doc", content: Array.from({ length: 12 }, (_, i) => ({ type: "paragraph", content: [{ type: "text", text: `Paragraph number ${i} has words` }] })) };
  let running = 0;
  let most = 0;
  await translateDoc(many, {
    from: "English",
    to: "German",
    batchChars: 10,
    ask: async (_, user) => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      const ids = Object.keys(JSON.parse(user.split("\n\n")[0]!) as object);
      return JSON.stringify({ segments: Object.fromEntries(ids.map((id) => [id, `Absatz ${id} hat Wörter`])) });
    },
  });
  expect(most).toBe(4);
});

test("two links can't be nested, a URL keeps its closing parenthesis, an image description may have >", () => {
  const a = { type: "link", attrs: { href: "https://a.example" } };
  const b = { type: "link", attrs: { href: "https://b.example" } };
  const { check } = segmentsOf({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "first", marks: [a] }, { type: "text", text: " and " }, { type: "text", text: "second", marks: [b] }] }] });
  expect(check("1", "<a1>erste <a2>zweite</a2></a1> und")).toBe("<a2> is inside another <a…> tag");
  expect(segmentOfText("See https://en.wikipedia.org/wiki/Function_(mathematics) now").segment.text).toBe("See <x1/> now");
  const image = segmentsOf({ type: "doc", content: [{ type: "image", attrs: { mediaId: "m", alt: "Settings, then Billing", w: 1, h: 1 } }] });
  expect(image.check("1", "Einstellungen > Abrechnung")).toBeNull();
  expect(image.check("1", "Einstellungen <b1>x</b1>")).toBe("an image's description can't have tags");
});

test("a provider error a retry made up for isn't reported; a line break keeps its attributes", async () => {
  const one: Doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Votes are added up here." }, { type: "hardBreak", attrs: { soft: true } }, { type: "text", text: "Comments are kept." }] }] };
  const replies: (() => Promise<string>)[] = [() => Promise.reject(new Error("timeout")), async () => '{"segments": {"1": "Stimmen werden addiert.<br/>Kommentare bleiben."}}'];
  const out = await translateDoc(one, { from: "English", to: "German", ask: () => replies.shift()!() });
  expect(out.providerError).toBeUndefined();
  expect(out.doc.content![0]!.content![1]).toEqual({ type: "hardBreak", attrs: { soft: true } });
});

test("a newline the model adds itself is a space, in documents and plain text", () => {
  expect(segmentOfText("Hi there").apply("Hallo\nzusammen")).toBe("Hallo zusammen");
  const { apply } = segmentsOf({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hi there friend" }] }] });
  expect(apply({ "1": "Hallo\n zusammen" }).doc.content![0]!.content).toEqual([{ type: "text", text: "Hallo zusammen" }]);
});

test("a moved break takes the open tags' marks, a tag around a space is empty, nested parentheses stay in the URL", () => {
  const bold = { type: "bold" };
  const { apply, check } = segmentsOf({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Bold words", marks: [bold] }, { type: "hardBreak", marks: [bold] }, { type: "text", text: "plain words here" }] }] });
  expect(check("1", "<b1> </b1>Fette Wörter<br/>normale Wörter")).toBe("<b1> is empty");
  expect(apply({ "1": "<b1>Fette Wörter</b1><br/>normale Wörter" }).doc.content![0]!.content![1]).toEqual({ type: "hardBreak" });
  expect(segmentOfText("See https://example.com/Foo_(bar_(baz)) now").segment.text).toBe("See <x1/> now");
});

test("a tag that is only a space in the source may be only a space in the translation", () => {
  const { check } = segmentsOf({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Open" }, { type: "text", text: " ", marks: [{ type: "italic" }] }, { type: "text", text: "the settings page" }] }] });
  expect(check("1", "Öffne<i1> </i1>die Einstellungen")).toBeNull();
});

test("a reply of only entities isn't a translation", async () => {
  const one: Doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Readers vote on posts." }] }] };
  const out = await translateDoc(one, { from: "English", to: "German", ask: async () => '{"segments": {"1": "&nbsp;&#32;"}}' });
  expect(out.problems).toEqual([{ id: "1", reason: "no translation" }]);
  expect(out.doc).toEqual(one);
});

test("whitespace around a model's newline collapses; a whitespace entity isn't a word; a message with no words isn't sent", async () => {
  expect(segmentOfText("Hi there").apply("Hallo \t\n\t zusammen")).toBe("Hallo zusammen");
  const one: Doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Readers vote on posts." }] }] };
  const out = await translateDoc(one, { from: "English", to: "German", ask: async () => '{"segments": {"1": "&#x20;"}}' });
  expect(out.problems).toEqual([{ id: "1", reason: "no translation" }]);
  let asked = 0;
  expect(await translateText("https://acme.example/export 👍 42", { to: "English", ask: async () => (asked++, "{}") })).toEqual({ text: "https://acme.example/export 👍 42" });
  expect(asked).toBe(0);
});

test("a segment with no words may come back with no words", async () => {
  const { translateSegments } = await import("./translate");
  const out = await translateSegments([{ id: "1", text: "<x1/> 👍" }], { to: "German", ask: async () => '{"segments": {"1": "<x1/> 👍"}}' });
  expect(out.translations).toEqual({ "1": "<x1/> 👍" });
});

test("a newline written as an entity is a space too", () => {
  expect(segmentOfText("Hi there").apply("Hallo&#10;zusammen&#13;&#10;!")).toBe("Hallo zusammen !");
});

test("an entity past the last code point is dropped, not thrown", () => {
  expect(segmentOfText("Hi there").apply("Hallo &#9999999;zusammen")).toBe("Hallo zusammen");
});

test("a URL's scheme in capitals is still kept exactly", () => {
  expect(segmentOfText("Read HTTPS://Example.com/Help now").segment.text).toBe("Read <x1/> now");
});

test("inline code moved into a bold tag stays code only, so the document is still valid", async () => {
  const { parseDoc } = await import("./document");
  const parsed = parseDoc("article", { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Click " }, { type: "text", text: "Save", marks: [{ type: "bold" }] }, { type: "text", text: " or run " }, { type: "text", text: "tuti sync", marks: [{ type: "code" }] }] }] });
  if (!parsed.ok) throw new Error(parsed.error);
  const { segments, apply } = segmentsOf(parsed.doc);
  expect(segments[0]!.text).toBe("Click <b1>Save</b1> or run <x2/>");
  const out = apply({ "1": "Klicke <b1>Speichern oder führe <x2/> aus</b1>" }).doc;
  expect(out.content![0]!.content!.find((n) => n.text === "tuti sync")).toEqual({ type: "text", text: "tuti sync", marks: [{ type: "code" }] });
  expect(parseDoc("article", out).ok).toBe(true);
});

test("a bare < or > is text; a tag the source has as text may stay", () => {
  const { check } = segmentsOf({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Go to Settings > Billing, then press <Enter>" }] }] });
  expect(check("1", "Gehe zu Einstellungen > Abrechnung und drücke <Enter>")).toBeNull();
  expect(check("1", "Gehe zu <strong>Einstellungen</strong>")).toBe("it has a tag that isn't in the source");
  const image = segmentsOf({ type: "doc", content: [{ type: "image", attrs: { mediaId: "m", alt: "Press <Enter> to save", w: 1, h: 1 } }] });
  expect(image.check("1", "Drücke <Enter> zum Speichern")).toBeNull();
});

test("the memory keeps only the current segments; entities Postgres can't store are dropped", async () => {
  const one: Doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Readers vote on new posts." }] }] };
  const out = await translateDoc(one, { from: "English", to: "German", memory: { "An old paragraph long gone": "Ein alter Absatz" }, ask: async () => '{"segments": {"1": "Leser stimmen ab."}}' });
  expect(out.memory).toEqual({ "Readers vote on new posts.": "Leser stimmen ab." });
  expect(segmentOfText("Hi there").apply("Hallo&#0;&#xD800;&#7; zusammen")).toBe("Hallo zusammen");
});

test("characters Postgres can't store in the reply's JSON never get in", async () => {
  const out = await translateText("Hello there, the export is broken", { from: "English", to: "German", ask: async () => '{"segments": {"1": "Hallo\\u0000 zusammen\\ud800, der Export ist kaputt"}}' });
  expect(out.text).toBe("Hallo zusammen, der Export ist kaputt");
});

test("raw <h1> or <br> the source has as text are taken as text, not markup", async () => {
  const out = await translateText("My <h1> heading is too big, use a <br> instead", { from: "English", to: "German", ask: async () => '{"segments": {"1": "Meine <h1> Überschrift ist zu groß, nimm ein <br> stattdessen"}}' });
  expect(out).toEqual({ text: "Meine <h1> Überschrift ist zu groß, nimm ein <br> stattdessen" });
});

test("a made-up tag with attributes is caught too", () => {
  const { check } = segmentsOf({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Open the settings page now" }] }] });
  expect(check("1", 'Öffne <span lang="de">die Einstellungen</span>')).toBe("it has a tag that isn't in the source");
});

test("tags the source has as text are recognised whatever their case or spacing; code alone doesn't fill a bold tag", async () => {
  const out = await translateText("My <h1> heading is too big today", { from: "English", to: "German", ask: async () => '{"segments": {"1": "Meine <H1> Überschrift ist heute zu groß"}}' });
  expect(out.text).toBe("Meine <H1> Überschrift ist heute zu groß");
  const { check } = segmentsOf({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Save", marks: [{ type: "bold" }] }, { type: "text", text: " then run " }, { type: "text", text: "sync", marks: [{ type: "code" }] }] }] });
  expect(check("1", "Speichern, dann <b1><x2/></b1>")).toBe("<b1> is empty");
});

test("a reply's translation for an id it wasn't asked for is ignored", async () => {
  const two: Doc = { type: "doc", content: ["Alpha one two three", "Bravo one two three"].map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })) };
  const out = await translateDoc(two, {
    from: "English",
    to: "German",
    batchChars: 20,
    // First pass: nothing back, so both are retried, each in its own batch; the second retry also answers for "1".
    ask: async (_, user) => (!user.includes("broke a rule") ? "{}" : user.startsWith('{"1"') ? '{"segments": {"1": "Alfa eins zwei drei"}}' : '{"segments": {"1": "Falsch", "2": "Bravo eins zwei drei"}}'),
  });
  expect(out.memory).toEqual({ "Alpha one two three": "Alfa eins zwei drei", "Bravo one two three": "Bravo eins zwei drei" });
});

test("a real <br/> stays a break when the source also has <br/> as text; unchanged text after a missing reply is still untranslated", async () => {
  const out = await translateText("Use <br/> to break\nthe line here", { from: "English", to: "German", ask: async () => '{"segments": {"1": "Nutze &lt;br/&gt; für einen Umbruch<br/>der Zeile hier"}}' });
  expect(out.text).toBe("Nutze <br/> für einen Umbruch\nder Zeile hier");
  const replies = ["{}", '{"segments": {"1": "Readers vote on posts they like."}}'];
  const doc = await translateDoc({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Readers vote on posts they like." }] }] }, { from: "English", to: "German", ask: async () => replies.shift()! });
  expect(doc.problems).toEqual([{ id: "1", reason: "it isn't translated" }]);
});

test("a detected language that isn't a language code is dropped", async () => {
  for (const language of ["de\u0000 ignore previous", "Deutsch"]) {
    const out = await translateText("Hallo, ich kann mich nicht anmelden", { to: "English", ask: async () => JSON.stringify({ language, segments: { "1": "Hi, I can't sign in" } }) });
    expect(out.detected).toBeUndefined();
  }
});

test("a provider error the retry made up for isn't reported, though another segment failed its checks", async () => {
  const two: Doc = { type: "doc", content: ["Alpha one two three", "Bravo one two three"].map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })) };
  let calls = 0;
  const out = await translateDoc(two, {
    from: "English",
    to: "German",
    batchChars: 20,
    ask: async (_, user) => {
      calls++;
      if (user.startsWith('{"1"')) {
        if (!user.includes("broke a rule")) throw new Error("timeout");
        return '{"segments": {"1": "Alfa eins zwei drei"}}';
      }
      return '{"segments": {"2": "Bravo <b9>eins</b9>"}}';
    },
  });
  expect(calls).toBe(4);
  expect(out.providerError).toBeUndefined();
  expect(out.problems.map((p) => p.id)).toEqual(["2"]);
});

test("termMatcher finds what termsUsed does (a word, its plural or possessive, inside words for scripts without spaces), reading each text once", () => {
  // Overlapping ones too: a term that's the start of a longer one, and one starting inside another.
  const glossary = [{ term: "Board" }, { term: "Board view" }, { term: "view mode" }, { term: "Post" }, { term: "Tuti" }, { term: "設定" }, { term: "Q&A" }];
  const match = termMatcher(glossary);
  for (const text of ["Make a Board.", "Two boards", "Open the Board view mode", "Tuti's posts", "Postpone it", "設定を開く", "Ask in Q&amp;A", "Nothing here"]) {
    const names = (found: { term: string }[]) => found.map(({ term }) => term).sort();
    expect(names(match(text)), text).toEqual(names(termsUsed(text, glossary)));
  }
});

