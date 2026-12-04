import { expect, test } from "vitest";

import { byDate, columnDates, CSV_LIMITS, csvTable, csvText, mappingByName, mappingFromPicks, mappingProblem, parseCsv, rowsProblem, uniqueIds } from "./csv";

test("RFC 4180: quoted fields hold commas, line breaks and doubled quotes; CRLF, LF and CR end rows; a byte-order mark is dropped", () => {
  expect(parseCsv('a,b\r\n1,2\r\n')).toEqual([["a", "b"], ["1", "2"]]);
  expect(parseCsv('a,"b, c","say ""hi"""\n"two\r\nlines",,x')).toEqual([
    ["a", "b, c", 'say "hi"'],
    ["two\r\nlines", "", "x"],
  ]);
  expect(parseCsv("a\rb")).toEqual([["a"], ["b"]]);
  expect(parseCsv("﻿email\ne2e-x@example.com")).toEqual([["email"], ["e2e-x@example.com"]]);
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

test("a table: rows of only empty cells, as spreadsheets end their exports, are blank too", () => {
  expect(csvTable("Title,Status\nA,open\n,\n , \n")).toEqual({ header: ["Title", "Status"], rows: [["A", "open"]], lines: [2] });
  // A blank row before a bad one: the bad row by its own number in the spreadsheet.
  expect(() => csvTable("Title,Status\n,\nA\n")).toThrow("Row 3 has a different number of columns from the header (2).");
  expect(rowsProblem("posts", csvTable("Title,Status\nA,open\n,\n\n,planned\n"), ["title", "status"])).toBe("Row 5 has no “title”.");
  expect(rowsProblem("people", csvTable("Email,Name\n,\ne2e-a@example.com,A\nnope,B\n"), ["email", "name"])).toBe("Row 4: “email” isn't an email address.");
});

test("a table: blank lines left out, ragged rows refused by their row numbers, an empty file or one without rows refused", () => {
  expect(csvTable(" Email ,Name\n\ne2e-a@example.com,Ann\n")).toEqual({ header: ["Email", "Name"], rows: [["e2e-a@example.com", "Ann"]], lines: [3] });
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

test("a column's dates: ISO (a time without a zone in UTC); day first when one of its dates says so, else month first; none when unreadable", () => {
  const iso = columnDates(["2024-01-10", "2024-01-10 09:30"]);
  expect([iso("2024-01-10"), iso("2024-01-10 09:30"), iso("2024-01-10T09:30:00+02:00")]).toEqual(["2024-01-10T00:00:00.000Z", "2024-01-10T09:30:00.000Z", "2024-01-10T07:30:00.000Z"]);
  const dayFirst = columnDates(["04/03/2024", "25/12/2023"]);
  expect([dayFirst("04/03/2024"), dayFirst("25.12.2023 18:05")]).toEqual(["2024-03-04T00:00:00.000Z", "2023-12-25T18:05:00.000Z"]);
  const monthFirst = columnDates(["04/03/2024", "12/31/2023"]);
  expect(monthFirst("04/03/2024")).toBe("2024-04-03T00:00:00.000Z");
  expect([monthFirst("02/31/2024"), monthFirst("soon"), monthFirst(""), monthFirst(undefined)]).toEqual(["", "", "", ""]);
  // Two-digit years and AM or PM, by the same rule.
  const short = columnDates(["25/12/23 9:05 PM", "04/03/24"]);
  expect([short("25/12/23 9:05 PM"), short("04/03/24"), short("01/01/99 12:30 am")]).toEqual(["2023-12-25T21:05:00.000Z", "2024-03-04T00:00:00.000Z", "1999-01-01T00:30:00.000Z"]);
});

test("rows: none comes in without what its file needs, or with an address that isn't one, unsaid", () => {
  const table = (text: string) => csvTable(text);
  expect(rowsProblem("people", table("Email,Name\nAnn Lee <e2e-ANN@example.com>,Ann\n,Bo\n,Cy\n"), ["email", "name"])).toBe("Rows 3 and 4 have no “email”.");
  expect(rowsProblem("people", table("Email\nn/a\n"), ["email"])).toBe("Row 2: “email” isn't an email address.");
  expect(rowsProblem("posts", table("Title,Voters\nA,\"e2e-a@example.com; Bo <e2e-bo@example.com>\"\nB,lots\n"), ["title", "voters"])).toBe("Row 3: “voters” holds something that isn't an email address.");
  expect(rowsProblem("posts", table("Title,Author\nA,\nB,e2e-b@example.com\n"), ["title", "authorEmail"])).toBeNull();
});

test("oldest first, undated ones after them all, each in the file's order", () => {
  const items = ["2024-03-01T00:00:00.000Z", "", "2023-01-01T00:00:00.000Z", "", "2024-03-01T00:00:00.000Z"].map((createdAt, i) => ({ createdAt, i }));
  expect(byDate(items).map(({ i }) => i)).toEqual([2, 0, 4, 1, 3]);
});

test("ids from repeated keys never meet one the file gives itself", () => {
  expect(uniqueIds(["id:a", "id:a", "id:a#2"])).toEqual(["id:a", "id:a#2", "id:a#2#2"]);
  expect(uniqueIds(["id:a#2", "id:a", "id:a"])).toEqual(["id:a#2", "id:a", "id:a#3"]);
  expect(uniqueIds(["id:a", "id:a#3", "id:a", "id:a", "id:a"])).toEqual(["id:a", "id:a#3", "id:a#2", "id:a#4", "id:a#5"]);
  // Thousands of one key: each its own.
  const many = uniqueIds(Array<string>(20_000).fill("title:same"));
  expect(new Set(many).size).toBe(20_000);
  expect(many.at(-1)).toBe("title:same#20000");
});

test("an address is checked only within 400 characters, a name around it included", () => {
  const cell = (length: number) => `${"N".repeat(length - " <e2e-ann@example.com>".length)} <e2e-ann@example.com>`;
  const people = (value: string) => rowsProblem("people", { header: ["Email"], rows: [[value]], lines: [2] }, ["email"]);
  expect(people(cell(400))).toBeNull();
  expect(people(cell(401))).toBe("Row 2: “email” isn't an email address.");
});
test("people's properties within what Users keeps: 50 columns (the company among them), names of 1 to 64 characters, values of 200", () => {
  const columns = (n: number) => Array.from({ length: n }, (_, i) => `P${i + 1}`);
  expect(mappingProblem("people", ["Email", ...columns(50)], ["email", ...columns(50).map(() => "property")])).toBeNull();
  expect(mappingProblem("people", ["Email", ...columns(51)], ["email", ...columns(51).map(() => "property")])).toBe("Up to 50 columns can be properties; 51 are. Leave some out.");
  expect(mappingProblem("people", ["Email", "Company", ...columns(50)], ["email", "company", ...columns(50).map(() => "property")])).toBe(
    "Up to 49 columns can be properties beside the company; 50 are. Leave some out.",
  );
  expect(mappingProblem("people", ["Email", "n".repeat(64), "N".repeat(65)], ["email", "property", "property"])).toBe(
    `A property's column needs a name of 1 to 64 characters: rename “${"N".repeat(20)}…”, or leave it out.`,
  );
  // The spreadsheet's own row numbers, blank rows counted.
  const table = csvTable(`Email,Plan\ne2e-a@example.com,${"x".repeat(200)}\n,\ne2e-b@example.com,${"x".repeat(201)}\n`);
  expect(rowsProblem("people", table, ["email", "property"])).toBe("Row 4: a property is over 200 characters.");
  expect(rowsProblem("people", table, ["email", null])).toBeNull();
});

test("two columns of one property name (as it's kept: trimmed), or one named as the company's, are refused", () => {
  expect(mappingProblem("people", ["Email", "Plan", " Plan "], ["email", "property", "property"])).toBe("Two columns would be the property “Plan”: rename one, or leave it out.");
  expect(mappingProblem("people", ["Email", "Org", "company"], ["email", "company", "property"])).toBe("Two columns would be the property “company”: rename one, or leave it out.");
  // Its case is its own; a column left out takes no name.
  expect(mappingProblem("people", ["Email", "Plan", "plan", "Plan"], ["email", "property", "property", null])).toBeNull();
});

test("the parser stops once a file is past the limits, before it's built whole; blank rows are only counted", () => {
  expect(() => parseCsv(",".repeat(1_000_000) + "x")).toThrow("The file has more than 100 columns: up to 100 come in.");
  expect(parseCsv(`x${",".repeat(CSV_LIMITS.columns - 1)}`)[0]).toHaveLength(CSV_LIMITS.columns);
  // Line breaks alone, or empty cells alone, keep nothing.
  expect(parseCsv("\n".repeat(1_000_000))).toEqual([]);
  expect(() => csvTable(",,,\n".repeat(100_000))).toThrow("The file is empty.");
  // A header and 20,000 rows that aren't blank come in; one more is refused.
  expect(parseCsv("a\n".repeat(CSV_LIMITS.rows + 1))).toHaveLength(CSV_LIMITS.rows + 1);
  expect(() => parseCsv("a\n".repeat(CSV_LIMITS.rows + 2))).toThrow("The file has more than 20,000 rows: up to 20,000 come in at once. Split it.");
});

test("a few hundred rows among tens of thousands of empty spreadsheet rows come in, each by its own row number", () => {
  const rows = Array.from({ length: 300 }, (_, i) => `Post ${i + 1},open`);
  const lines = ["Title,Status", ...rows.slice(0, 150), ...Array<string>(50_000).fill(",,"), ...rows.slice(150)];
  const table = csvTable(lines.join("\n"));
  expect(table.rows).toHaveLength(300);
  expect([table.lines[0], table.lines[149], table.lines[150], table.lines[299]]).toEqual([2, 151, 50_152, 50_301]);
  // A ragged row after them all is named by its number in the spreadsheet.
  expect(() => csvTable([...lines, "A,open,x"].join("\n"))).toThrow("Row 50302 has a different number of columns from the header (2).");
});
