import { expect, test } from "vitest";

import { csvTable, csvText, mappingByName, mappingFromPicks, mappingProblem, parseCsv } from "./csv";

test("RFC 4180: quoted fields hold commas, line breaks and doubled quotes; CRLF, LF and CR end rows; a byte-order mark is dropped", () => {
  expect(parseCsv('a,b\r\n1,2\r\n')).toEqual([["a", "b"], ["1", "2"]]);
  expect(parseCsv('a,"b, c","say ""hi"""\n"two\r\nlines",,x')).toEqual([
    ["a", "b, c", 'say "hi"'],
    ["two\r\nlines", "", "x"],
  ]);
  expect(parseCsv("a\rb")).toEqual([["a"], ["b"]]);
  expect(parseCsv("﻿email\nx@example.com")).toEqual([["email"], ["x@example.com"]]);
  // An empty quoted field at the end is still a field; a quote inside an unquoted one is kept.
  expect(parseCsv('a,""')).toEqual([["a", ""]]);
  expect(parseCsv('5" screen,b')).toEqual([['5" screen', "b"]]);
  expect(() => parseCsv('a,"never ends\nb')).toThrow("A quoted field never ends");
});

test("a file's text: UTF-8 (its byte-order mark dropped), UTF-16 by its mark, else Windows-1252", () => {
  expect(csvText(new Uint8Array([0xef, 0xbb, 0xbf, 0x63, 0xc3, 0xa9]))).toBe("cé");
  expect(csvText(new Uint8Array([0xff, 0xfe, 0x63, 0x00, 0xe9, 0x00]))).toBe("cé");
  expect(csvText(new Uint8Array([0x63, 0xe9]))).toBe("cé");
});

test("a table: blank lines left out, ragged rows refused by their row numbers, an empty file or one without rows refused", () => {
  expect(csvTable(" Email ,Name\n\na@example.com,Ann\n")).toEqual({ header: ["Email", "Name"], rows: [["a@example.com", "Ann"]] });
  expect(() => csvTable("a,b\n1,2\n1\n1,2,3\n")).toThrow("Rows 3 and 4 have a different number of columns from the header (2).");
  expect(() => csvTable("a,b\n1\n")).toThrow("Row 2 has a different number of columns from the header (2).");
  expect(() => csvTable("")).toThrow("The file is empty.");
  expect(() => csvTable("a,b\n")).toThrow("The file has a header but no rows.");
});

test("by column names: each field once, the likelier name first; a people file's other columns as properties", () => {
  expect(mappingByName("posts", ["Title", "Description", "Email", "Author email", "Votes", "Status", "Created at", "Notes"])).toEqual([
    "title",
    "details",
    null,
    "authorEmail",
    "voters",
    "status",
    "createdAt",
    null,
  ]);
  expect(mappingByName("people", ["E-mail", "Full name", "Plan", ""])).toEqual(["email", "name", "property", null]);
  expect(mappingByName("comments", ["Post title", "Comment", "User email"])).toEqual(["post", "text", "authorEmail"]);
});

test("the model's picks: a field taken by two columns stays with the likelier one", () => {
  const pick = (choice: string, p: number) => ({ choice, probabilities: { [choice]: p } });
  expect(mappingFromPicks("posts", [pick("title", 0.6), pick("title", 0.9), pick("none", 0.8)])).toEqual([null, "title", null]);
  expect(mappingFromPicks("people", [pick("email", 0.9), pick("email", 0.5), pick("property", 0.7)])).toEqual(["email", "property", "property"]);
});

test("a mapping's checks: one field per column of the file's kind, each once, the required ones there", () => {
  expect(mappingProblem("posts", ["Title", "Votes"], ["title", "voters"])).toBeNull();
  expect(mappingProblem("posts", ["Title", "Votes"], ["title"])).toBe("The mapping has 1 columns; the file has 2.");
  expect(mappingProblem("posts", ["Title", "Votes"], ["title", "email"])).toBe("A posts file has no field “email”.");
  expect(mappingProblem("posts", ["Title", "Name"], ["title", "title"])).toBe("Only one column can be “title”.");
  expect(mappingProblem("comments", ["Post", "By"], ["post", "authorEmail"])).toBe("Pick the column for “text”.");
  expect(mappingProblem("people", ["Email", "Plan", "Seats"], ["email", "property", "property"])).toBeNull();
});
