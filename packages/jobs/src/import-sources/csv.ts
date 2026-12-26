import { createHash } from "node:crypto";

import { fileKey } from "@tuti/content/media";
import { prisma } from "@tuti/db";
import { aiEnabled, decide, type DecisionQuestion, decisionsAvailable, log } from "@tuti/shared";
import { mediaStorage } from "@tuti/shared/storage";
import { MAX_PROPERTIES, MAX_PROPERTY_NAME, MAX_PROPERTY_TEXT } from "@tuti/shared/user-properties";
import { z } from "zod";

import { importsMeter } from "../ai-usage";

import type { FeaturebaseAuthor, FeaturebaseBoard, FeaturebaseComment, FeaturebaseContact, FeaturebasePost, FeaturebaseVoter } from "../featurebase";
import { textHtml } from "./canny";
import type { ImportSourceDefinition } from "./index";

/**
 * CSV as an import source (docs/plan.md, Level with UserJot, CSV import): up to three files the team uploaded (as an
 * article's file attachment is: uploads.create with a .csv name), people, posts and comments, each with the team's
 * mapping of its columns to fields. They're named on the import (`data_import.sourceState`, CsvImportState), never
 * sealed: nothing in them is a secret. Their rows come in Featurebase's shapes, as every source's do.
 */

/** A file's or a row's problem, said to the team: the start refuses it (400), a page fails the import with it. */
export class CsvError extends Error {}

/** The largest file read, and the most rows in one: a spreadsheet's export, not a database's. */
export const CSV_LIMITS = { bytes: 10 * 1024 * 1024, rows: 20_000, columns: 100 };

/**
 * RFC 4180's records: fields split by commas, rows by CRLF (or LF, or CR); a field in double quotes may hold commas,
 * line breaks and doubled quotes (`""`). A leading byte-order mark is dropped. Lenient where spreadsheets are: a quote
 * inside an unquoted field is kept as it is. A quoted field that never ends is refused. Blank rows (every cell empty
 * once trimmed: blank lines, and the `,,,` that closes many spreadsheets' exports) aren't kept, only counted: each row
 * kept has its own number in the spreadsheet (`line`: the first record is 1).
 */
export function csvRecords(text: string): { row: string[]; line: number }[] {
  // Stopped as soon as it's past the limits, never built whole: the header and CSV_LIMITS.rows rows that aren't blank,
  // and CSV_LIMITS.columns fields a row (the byte limit bounds the rest).
  const tooWide = () => fail(`The file has more than ${CSV_LIMITS.columns} columns: up to ${CSV_LIMITS.columns} come in.`);
  const tooLong = () => fail(`The file has more than ${CSV_LIMITS.rows.toLocaleString("en")} rows: up to ${CSV_LIMITS.rows.toLocaleString("en")} come in at once. Split it.`);
  const rows: { row: string[]; line: number }[] = [];
  let line = 0;
  const keep = (row: string[]) => {
    line++;
    if (row.some((cell) => cell.trim() !== "") && rows.push({ row, line }) > CSV_LIMITS.rows + 1) {
      tooLong();
    }
  };
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let wasQuoted = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') {
        field += c;
      } else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
      }
    } else if (c === '"' && field === "" && !wasQuoted) {
      quoted = wasQuoted = true;
    } else if (c === ",") {
      if (row.push(field) >= CSV_LIMITS.columns) {
        tooWide();
      }
      field = "";
      wasQuoted = false;
    } else if (c === "\r" || c === "\n") {
      if (c === "\r" && text[i + 1] === "\n") {
        i++;
      }
      row.push(field);
      keep(row);
      row = [];
      field = "";
      wasQuoted = false;
    } else {
      field += c;
    }
  }
  if (quoted) {
    throw new CsvError("A quoted field never ends: check the file's quotes.");
  }
  if (field !== "" || wasQuoted || row.length > 0) {
    row.push(field);
    keep(row);
  }
  return rows;
}

/** The records that aren't blank, as rows of fields (csvRecords). */
export const parseCsv = (text: string): string[][] => csvRecords(text).map(({ row }) => row);

/** A file's text: UTF-16 by its byte-order mark, else UTF-8, else Windows-1252 (Excel's own CSVs). */
export function csvText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes);
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** `lines`: each row's own number in the spreadsheet (the header's row 1, blank rows counted), for what's said about it. */
export type CsvTable = { header: string[]; rows: string[][]; lines: number[] };

/** "rows 3, 7 and 9" (the file's own row numbers, the header being 1), the first five. */
const rowNumbers = (numbers: number[]) => {
  const shown = numbers.slice(0, 5).map(String);
  const list = shown.length === 1 ? shown[0]! : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
  return `${numbers.length === 1 ? "Row" : "Rows"} ${list}${numbers.length > 5 ? ` (and ${numbers.length - 5} more)` : ""}`;
};

/**
 * The file as a header and its rows (blank lines left out, each row keeping its own number), within CSV_LIMITS; a row with more or fewer fields than
 * the header (ragged) is refused, saying which, as is a file without a header or rows.
 */
export function csvTable(text: string): CsvTable {
  // Blank rows left out by the parser, each other row with its own number.
  const [first, ...kept] = csvRecords(text);
  const header = first?.row;
  const rest = kept.map(({ row }) => row);
  if (!header) {
    return fail("The file is empty.");
  }
  if (header.length > CSV_LIMITS.columns) {
    return fail(`The file has ${header.length} columns: up to ${CSV_LIMITS.columns} come in.`);
  }
  if (rest.length === 0) {
    return fail("The file has a header but no rows.");
  }
  const ragged = kept.flatMap(({ row, line }) => (row.length === header.length ? [] : [line]));
  if (ragged.length > 0) {
    return fail(`${rowNumbers(ragged)} ${ragged.length === 1 ? "has" : "have"} a different number of columns from the header (${header.length}).`);
  }
  return { header: header.map((name) => name.trim()), rows: rest, lines: kept.map(({ line }) => line) };
}

function fail(message: string): never {
  throw new CsvError(message);
}

// The mapping

/** The fields each kind of file's columns may map to, as the decision model is told them. */
export const CSV_FIELDS = {
  people: {
    email: "The person's email address",
    name: "The person's name",
    company: "The company or organisation they belong to",
    property: "Anything else worth keeping about the person (their plan, role, country, an id): kept under the column's name",
  },
  posts: {
    id: "The post's own id in the other tool, which comments may refer to it by",
    title: "The post's title: the request or idea in a line",
    details: "The post's longer description or body",
    board: "The board, category or list it was posted in",
    status: "Its status (open, planned, in progress, done, …)",
    createdAt: "When it was posted (a date)",
    authorEmail: "The email address of whoever posted it",
    voters: "The email addresses of the people who voted for it, several in one cell",
    tags: "Its tags or labels, several in one cell",
  },
  comments: {
    post: "The title or id of the post the comment is on",
    authorEmail: "The email address of whoever wrote the comment",
    text: "The comment's text",
    createdAt: "When it was written (a date)",
  },
} as const;

export type CsvKind = keyof typeof CSV_FIELDS;
export const CSV_KINDS = Object.keys(CSV_FIELDS) as CsvKind[];
/** A file's mapping: per column, in order, its field, or null to leave it out. */
export type CsvMapping = (string | null)[];

/** Fields a file can't come in without. */
const REQUIRED: Record<CsvKind, string[]> = { people: ["email"], posts: ["title"], comments: ["post", "text"] };
/** The one field several columns may map to. */
const REPEATABLE = new Set(["property"]);

/** Why a mapping can't be used (null: it can), in words: one per column, fields of its kind, each once, the required ones there. */
export function mappingProblem(kind: CsvKind, header: string[], fields: CsvMapping): string | null {
  if (fields.length !== header.length) {
    return `The mapping has ${fields.length} columns; the file has ${header.length}.`;
  }
  const known: Record<string, string> = CSV_FIELDS[kind];
  const unknown = fields.find((field) => field !== null && !(field in known));
  if (unknown) {
    return `A ${kind} file has no field “${unknown}”.`;
  }
  const twice = fields.find((field, i) => field !== null && !REPEATABLE.has(field) && fields.indexOf(field) !== i);
  if (twice) {
    return `Only one column can be “${twice}”.`;
  }
  const missing = REQUIRED[kind].find((field) => !fields.includes(field));
  if (missing) {
    return `Pick the column for “${missing}”.`;
  }
  // A person's properties as Users keeps them (@tuti/shared/user-properties): at most MAX_PROPERTIES, the company among
  // them, each named in 1 to MAX_PROPERTY_NAME characters.
  const properties = header.filter((_, i) => fields[i] === "property");
  const room = MAX_PROPERTIES - (fields.includes("company") ? 1 : 0);
  if (properties.length > room) {
    return `Up to ${room} columns can be properties${room < MAX_PROPERTIES ? " beside the company" : ""}; ${properties.length} are. Leave some out.`;
  }
  const badNames = properties.filter((name) => name.trim().length === 0 || name.trim().length > MAX_PROPERTY_NAME);
  if (badNames.length > 0) {
    return `A property's column needs a name of 1 to ${MAX_PROPERTY_NAME} characters: rename ${badNames.map((name) => `“${name.slice(0, 20)}${name.length > 20 ? "…" : ""}”`).join(", ")}, or leave it out.`;
  }
  // Named as properties are kept (trimmed), the company's own (`company`) among them: two of one name would be one.
  const names = [...(fields.includes("company") ? ["company"] : []), ...properties.map((name) => name.trim())];
  const repeated = names.find((name, i) => names.indexOf(name) !== i);
  return repeated ? `Two columns would be the property “${repeated}”: rename one, or leave it out.` : null;
}

/** Fields that hold addresses: one, or several in a cell (voters). */
const ADDRESSES: Record<string, "one" | "several"> = { email: "one", authorEmail: "one", voters: "several" };

/**
 * Why the file's rows can't come in by a usable mapping (null: they can), naming the rows, so none is dropped unsaid: a
 * row without a value its file needs (a person's address, a post's title, a comment's post and text), with a property
 * longer than a property may be, or with an address that isn't one.
 */
export function rowsProblem(kind: CsvKind, table: CsvTable, fields: CsvMapping): string | null {
  const column = (field: string) => fields.indexOf(field);
  for (const field of REQUIRED[kind]) {
    const empty = table.rows.flatMap((row, i) => (row[column(field)]!.trim() ? [] : [table.lines[i]!]));
    if (empty.length > 0) {
      return `${rowNumbers(empty)} ${empty.length === 1 ? "has" : "have"} no “${field}”.`;
    }
  }
  // A property's value as Users keeps one: up to MAX_PROPERTY_TEXT characters.
  const long = table.rows.flatMap((row, i) => (row.some((cell, at) => fields[at] === "property" && cell.trim().length > MAX_PROPERTY_TEXT) ? [table.lines[i]!] : []));
  if (long.length > 0) {
    return `${rowNumbers(long)}: a property is over ${MAX_PROPERTY_TEXT} characters.`;
  }
  for (const [field, how] of Object.entries(ADDRESSES)) {
    const at = column(field);
    const bad = at < 0 ? [] : table.rows.flatMap((row, i) => ((how === "one" ? [row[at]!] : several(row[at])).every((value) => !value.trim() || emailOf(value)) ? [] : [table.lines[i]!]));
    if (bad.length > 0) {
      return `${rowNumbers(bad)}: “${field}” ${how === "one" ? "isn't an email address" : "holds something that isn't an email address"}.`;
    }
  }
  return null;
}

/** Column names (lowercase, letters and digits only) that say each field, for the mapping without the model. */
const NAMES: Record<CsvKind, Record<string, string[]>> = {
  people: {
    email: ["email", "emailaddress", "mail", "useremail", "contactemail"],
    name: ["name", "fullname", "username", "displayname", "contactname"],
    company: ["company", "companyname", "organization", "organisation", "account", "accountname"],
  },
  posts: {
    id: ["id", "postid", "ideaid", "uuid"],
    title: ["title", "posttitle", "subject", "idea", "request", "feature", "name"],
    details: ["details", "description", "body", "content", "text", "detail"],
    board: ["board", "boardname", "category", "list"],
    status: ["status", "state", "stage"],
    createdAt: ["created", "createdat", "createddate", "date", "postedat", "submittedat", "submitted", "timestamp"],
    authorEmail: ["authoremail", "email", "author", "submitter", "submitteremail", "createdby", "useremail", "postedby"],
    voters: ["voters", "votes", "voteremails", "upvoters", "votedby", "upvotes"],
    tags: ["tags", "tag", "labels", "label"],
  },
  comments: {
    post: ["post", "posttitle", "postid", "idea", "ideatitle", "title"],
    authorEmail: ["authoremail", "email", "author", "commenter", "createdby", "useremail"],
    text: ["text", "comment", "body", "content", "message"],
    createdAt: ["created", "createdat", "createddate", "date", "postedat", "timestamp"],
  },
};

const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * The mapping by column names alone (when the decision model isn't there): each field the first column named for it
 * (in NAMES' order of names, so "Author email" beats "Email" for the author); a people file's other columns as properties.
 */
export function mappingByName(kind: CsvKind, header: string[]): CsvMapping {
  const fields: CsvMapping = header.map(() => null);
  const names = header.map(plain);
  for (const [field, said] of Object.entries(NAMES[kind])) {
    for (const name of said) {
      const at = names.findIndex((n, i) => n === name && fields[i] === null);
      if (at >= 0) {
        fields[at] = field;
        break;
      }
    }
  }
  return kind === "people" ? fields.map((field, i) => field ?? (header[i] ? "property" : null)) : fields;
}

/**
 * The model's picks (per column, each option's probability) as a mapping: each field kept by the column likeliest to be
 * it, the others left out (a people file's as properties).
 */
export function mappingFromPicks(kind: CsvKind, picks: { choice: string; probabilities: Record<string, number> }[]): CsvMapping {
  const known: Record<string, string> = CSV_FIELDS[kind];
  const fields: CsvMapping = picks.map(({ choice }) => (choice in known ? choice : null));
  const best = (field: string) => fields.reduce((at, f, i) => (f === field && (at < 0 || picks[i]!.probabilities[field]! > picks[at]!.probabilities[field]!) ? i : at), -1);
  return fields.map((field, i) => (field === null || REPEATABLE.has(field) || best(field) === i ? field : kind === "people" ? "property" : null));
}

/** How much of a value the model sees: enough to tell an address from a date. */
const SHOWN = 100;

/**
 * A file's mapping (docs/plan.md, CSV import): the decision model's, given only the header and the first three rows,
 * one choice per column of its kind's fields or none; by column names (mappingByName) where it isn't there (no key, no
 * Decisions API, credits out) or doesn't answer. The team corrects it before the import starts.
 */
export async function csvMappingOf(projectId: string, kind: CsvKind, table: CsvTable): Promise<{ fields: CsvMapping; by: "model" | "names" }> {
  const meter = aiEnabled() && decisionsAvailable() ? await importsMeter(projectId) : null;
  if (!meter) {
    return { fields: mappingByName(kind, table.header), by: "names" };
  }
  const criteria: Record<string, string> = {
    ...CSV_FIELDS[kind],
    none: kind === "people" ? "Nothing worth keeping (a blank column, a row number)" : "None of these: left out",
  };
  const questions = Object.fromEntries(
    table.header.map((_, i): [string, DecisionQuestion] => [
      `column_${i + 1}`,
      { type: "choice", instructions: `Which field of a ${kind} file does column ${i + 1} hold, by its name and first values?`, criteria },
    ]),
  );
  const state = {
    file: kind,
    columns: table.header.map((name, i) => ({ column: i + 1, name: name.slice(0, SHOWN), first_values: table.rows.slice(0, 3).map((row) => row[i]!.slice(0, SHOWN)) })),
  };
  try {
    const answers = await decide(state, questions, { meter });
    return { fields: mappingFromPicks(kind, table.header.map((_, i) => answers[`column_${i + 1}`] as { choice: string; probabilities: Record<string, number> })), by: "model" };
  } catch (error) {
    log.warn("Mapping a CSV file by the decision model failed; by its column names instead", { projectId, error });
    return { fields: mappingByName(kind, table.header), by: "names" };
  }
}

// The source

/** What a CSV import reads: each file it was given, by its kind, with the mapping it started with. */
export type CsvImportState = { files: Partial<Record<CsvKind, { mediaId: string; fields: CsvMapping }>> };

/** A file's bytes from media storage (its attachment's key), at most CSV_LIMITS.bytes. */
export async function csvFile(mediaId: string): Promise<CsvTable> {
  const storage = mediaStorage();
  if (!storage) {
    return fail("Uploads aren't set up on this server.");
  }
  const bytes = await storage.get(fileKey(mediaId), CSV_LIMITS.bytes + 1);
  if (bytes.byteLength > CSV_LIMITS.bytes) {
    return fail(`The file is over ${CSV_LIMITS.bytes / 1024 / 1024} MB. Split it.`);
  }
  return csvTable(csvText(bytes));
}

/** A row as its fields' values (a people file's properties apart, by column name), trimmed, empty ones left out. */
function records(table: CsvTable, fields: CsvMapping) {
  return table.rows.map((row) => {
    const values: Record<string, string> = {};
    const properties: Record<string, string> = {};
    row.forEach((cell, i) => {
      const value = cell.trim();
      const field = fields[i];
      if (value && field === "property") {
        properties[table.header[i]!] = value;
      } else if (value && field) {
        values[field] = value;
      }
    });
    return { values, properties };
  });
}

/** As the API takes an address (users.sync, conversations.start): zod's check, within 320 characters. */
const EMAIL = z.email().max(320);
/** An address as given (lowercase), or null for anything that isn't one; "Ann Lee <ann@example.com>": the address in it. */
const emailOf = (value: string | undefined) => {
  const text = value?.trim() ?? "";
  // Longer than any address with a name: never checked.
  if (text.length > 400) {
    return null;
  }
  const open = text.lastIndexOf("<");
  const email = (text.endsWith(">") && open >= 0 ? text.slice(open + 1, -1) : text).trim().toLowerCase();
  return email && EMAIL.safeParse(email).success ? email : null;
};
/** A cell's several values (voters, tags): split by commas, semicolons or line breaks. */
const several = (value: string | undefined) => (value ?? "").split(/[,;\n]+/).map((item) => item.trim()).filter(Boolean);

/** A person's id here: their address (the same one in every file, and every import). */
const personId = (email: string) => `email:${email}`;

/** Tuti's statuses by what other tools and spreadsheets call them (postStatus reads Tuti's names). */
const STATUSES: Record<string, string> = {
  open: "open",
  new: "open",
  "under review": "under review",
  "in review": "under review",
  reviewing: "under review",
  "needs review": "under review",
  planned: "planned",
  next: "planned",
  later: "planned",
  "up next": "planned",
  "in progress": "in progress",
  started: "in progress",
  building: "in progress",
  "in development": "in progress",
  doing: "in progress",
  completed: "completed",
  complete: "completed",
  done: "completed",
  shipped: "completed",
  released: "completed",
  live: "completed",
  closed: "closed",
  rejected: "closed",
  declined: "closed",
  "won't do": "closed",
  "wont do": "closed",
  archived: "closed",
};
const statusName = (value: string | undefined) => STATUSES[(value ?? "").trim().toLowerCase().replace(/[-_]+/g, " ")] ?? "open";

/** Day, month and year by slashes, dots or dashes, maybe with a time. */
const NUMERIC_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2}),?(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]m)?)?$/i;
/** An ISO 8601 date and time without a zone. */
const ZONELESS = /^\d{4}-\d{2}-\d{2}[ T]\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?$/;

/**
 * A column's dates as ISO 8601, "" for none or one that can't be read (undated posts come in at the time they're
 * imported, after the dated ones): ISO 8601 (a time without a zone in UTC); day, month and year (two or four digits, a
 * time maybe with AM or PM) with the day first when
 * any of the column's dates says so (its first number past 12), else the month first; anything else as Date reads it.
 * ponytail: a date that can't be read isn't counted; count it once teams send odd ones.
 */
export function columnDates(column: (string | undefined)[]): (value: string | undefined) => string {
  const dayFirst = column.some((value) => Number(NUMERIC_DATE.exec(value?.trim() ?? "")?.[1]) > 12);
  return (value) => {
    const text = value?.trim();
    if (!text) {
      return "";
    }
    const numeric = NUMERIC_DATE.exec(text);
    let date: Date;
    if (numeric) {
      const [, first, second, written, hour, minutes, seconds] = numeric.map(Number) as number[];
      const [day, month] = dayFirst ? [first!, second!] : [second!, first!];
      // Two digits: this century's up to 69, else the last's (as spreadsheets read them).
      const year = written! < 100 ? written! + (written! < 70 ? 2000 : 1900) : written!;
      const meridiem = numeric[7]?.toLowerCase();
      const hours = meridiem ? (hour! % 12) + (meridiem === "pm" ? 12 : 0) : hour || 0;
      date = new Date(Date.UTC(year, month - 1, day, hours, minutes || 0, seconds || 0));
      // 31/02 rolls over into March: not a date.
      if (date.getUTCDate() !== day || date.getUTCMonth() !== month - 1) {
        return "";
      }
    } else {
      date = new Date(ZONELESS.test(text) ? `${text.replace(" ", "T")}Z` : text);
    }
    return Number.isNaN(date.getTime()) ? "" : date.toISOString();
  };
}

/** Records the file names by their content, so the same row in a later export is the same record. */
const hashId = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
/** A title or post reference as matched: case and spacing aside. */
const titleKey = (title: string) => title.trim().toLowerCase().replace(/\s+/g, " ");

/** The board posts without one come into. */
const NO_BOARD = "Feedback";
/** The most rows one page of people or comments brings (`big`: of posts too, while none is refused), each page saved in its own transaction. Tests shorten them. */
export const CSV_PAGE = { rows: 100, big: 250 };

/** Oldest first (ISO 8601 compares as text); undated ones ("") after them all, each kept in the file's order. */
export const byDate = <T extends { createdAt: string }>(items: T[]) =>
  items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => {
      const [x, y] = [a.item.createdAt, b.item.createdAt];
      return x && y ? (x < y ? -1 : x > y ? 1 : a.i - b.i) : x ? -1 : y ? 1 : a.i - b.i;
    })
    .map(({ item }) => item);

/**
 * Ids for records keyed by what they hold, each taken once: a repeated key gets `#2`, `#3`… past any id already given,
 * so a file holding `a`, `a` and `a#2` gives `a`, `a#2` and `a#2#2`. The same file gives the same ids each time.
 */
export function uniqueIds(keys: string[]): string[] {
  const taken = new Set<string>();
  // Each key's next suffix to try: every one below it is taken already (`taken` only grows), so a run of the same key
  // never scans from 2 again.
  const next = new Map<string, number>();
  return keys.map((key) => {
    let id = key;
    let n = next.get(key) ?? 2;
    while (taken.has(id)) {
      id = `${key}#${n++}`;
    }
    next.set(key, n);
    taken.add(id);
    return id;
  });
}

/** A page of a list from a numeric cursor (its first row), CSV_PAGE's length. */
function pageOf<T>(all: T[], cursor: string | null, big = false) {
  const from = Number(cursor ?? 0);
  const to = from + (big ? CSV_PAGE.big : CSV_PAGE.rows);
  return { items: all.slice(from, to), next: to < all.length ? String(to) : null };
}

/**
 * What files were read as (`of`: their uploads, which never change, and mappings), kept for the worker's next pages:
 * every page connects again, and brings a hundred rows of up to 20,000. ponytail: the last few files, in memory; per
 * import on disk if workers run many large CSV imports at once.
 */
const kept = new Map<string, Promise<unknown>>();
function keptFor<T>(of: unknown[], read: () => Promise<T>): Promise<T> {
  const key = JSON.stringify(of);
  const known = kept.get(key);
  if (known) {
    return known as Promise<T>;
  }
  const reading = read();
  // A read that failed (storage didn't answer) is read again next time.
  reading.catch(() => kept.delete(key));
  kept.set(key, reading);
  for (const old of [...kept.keys()].slice(0, -8)) {
    kept.delete(old);
  }
  return reading;
}

/** A file's rows by field, or none without it. */
async function rowsOf(state: CsvImportState, kind: CsvKind) {
  const file = state.files[kind];
  return file ? records(await csvFile(file.mediaId), file.fields) : [];
}

/** A person by address: theirs from the people file, else only their address. */
const leadOf = (email: string, people?: Map<string, FeaturebaseContact>): FeaturebaseContact => people?.get(personId(email)) ?? { id: personId(email), type: "lead", email };
/** Whoever wrote a post or comment, by their address; none: someone of their own (a guest). */
function authorOf(value: string | undefined): FeaturebaseAuthor {
  const email = emailOf(value);
  return email ? { id: personId(email), email, type: "lead" } : { id: null, type: "guest" };
}

/** The people file's people, by their id (their address): the first row for an address is them. */
async function readPeople(state: CsvImportState) {
  const people = new Map<string, FeaturebaseContact>();
  for (const { values, properties } of await rowsOf(state, "people")) {
    const email = emailOf(values.email);
    if (email && !people.has(personId(email))) {
      people.set(personId(email), {
        id: personId(email),
        // An address in a file is the team's word, not the person's: never matched to someone who signed in with it.
        type: "lead",
        email,
        name: values.name,
        companies: values.company ? [{ name: values.company }] : null,
        customFields: properties,
      });
    }
  }
  return people;
}

/** The posts file's posts (oldest first), boards and each post's voters. */
async function readPosts(state: CsvImportState) {
  const rows = (await rowsOf(state, "posts")).filter(({ values }) => values.title);
  const dateOf = columnDates(rows.map(({ values }) => values.createdAt));
  // By their id column with their title (two spreadsheets both numbering their posts 1, 2, 3 never meet), else their
  // title alone; a second post of the same key numbered.
  const ids = uniqueIds(rows.map(({ values }) => (values.id ? `id:${hashId(values.id, titleKey(values.title!))}` : `title:${titleKey(values.title!)}`)));
  const posts = rows.map(({ values }, i) => {
    const createdAt = dateOf(values.createdAt);
    const post: FeaturebasePost = {
      id: ids[i]!,
      title: values.title!,
      content: textHtml(values.details, null),
      boardId: titleKey(values.board ?? NO_BOARD),
      status: { name: statusName(values.status) } as FeaturebasePost["status"],
      author: authorOf(values.authorEmail),
      createdAt,
      updatedAt: createdAt,
      eta: null,
      inReview: false,
      portalHidden: false,
      tags: several(values.tags).map((name) => ({ name })),
    };
    return { post, voters: [...new Set(several(values.voters).flatMap((voter) => emailOf(voter) ?? []))] };
  });
  const boards = new Map<string, FeaturebaseBoard>();
  for (const { values } of rows) {
    const name = values.board ?? NO_BOARD;
    if (!boards.has(titleKey(name))) {
      boards.set(titleKey(name), { id: titleKey(name), name });
    }
  }
  // A comment's post by the id column's value, or by its title (as commentTitle keys it): the first post with it.
  const byIdColumn = new Map<string, string>();
  const byTitle = new Map<string, string>();
  rows.forEach(({ values }, i) => {
    if (values.id && !byIdColumn.has(values.id)) {
      byIdColumn.set(values.id, ids[i]!);
    }
    if (!byTitle.has(commentTitle(values.title!))) {
      byTitle.set(commentTitle(values.title!), ids[i]!);
    }
  });
  return {
    byIdColumn,
    byTitle,
    boards: [...boards.values()],
    posts: byDate(posts.map(({ post }) => post)),
    voters: new Map(posts.map(({ post, voters }) => [post.id, voters.map((email): FeaturebaseVoter => ({ ...leadOf(email), type: "lead" }))])),
  };
}

/** A title as a post's is kept (at most 120 characters), matched case and spacing aside. */
const commentTitle = (ref: string) => titleKey(ref.slice(0, 120));

/**
 * A page of the comments file's comments (oldest first; `cursor`: the first row of it), each on the post it names, by
 * this import's posts file first: its id column (an id means nothing outside its own file), then its titles; else by
 * title among the posts this project's earlier CSV imports brought (case and spacing aside; the first of that title).
 * One on no such post is on a post left out.
 */
async function readComments(state: CsvImportState, projectId: string | undefined, cursor: string | null, file: { byIdColumn: Map<string, string>; byTitle: Map<string, string> }, bigPages?: boolean) {
  const keyOf = commentTitle;
  const inFile = (ref: string) => file.byIdColumn.get(ref) ?? file.byTitle.get(keyOf(ref));
  // The database only for posts the file doesn't have: every row's, before the page, so each comment's id is its post's.
  // ponytail: one query per page over all of them; kept per import if comments files grow past a few thousand posts.
  const { rows, refs } = await keptFor(["comments", state.files], async () => {
    const rows = (await rowsOf(state, "comments")).filter(({ values }) => values.post && values.text);
    return { rows, refs: [...new Set(rows.map(({ values }) => values.post!.trim()).filter((ref) => !inFile(ref)))] };
  });
  const found =
    projectId && refs.length > 0
      ? await prisma.$queryRaw<{ externalId: string; title: string }[]>`
        SELECT r."externalId", regexp_replace(lower(trim(p.title)), '[[:space:]]+', ' ', 'g') AS title FROM imported_record r JOIN post p ON p.id = r."localId"
        WHERE r."projectId" = ${projectId} AND r.source = 'CSV' AND r.kind = 'post'
          AND regexp_replace(lower(trim(p.title)), '[[:space:]]+', ' ', 'g') = ANY(${refs.map(keyOf)}::text[])
        ORDER BY p.number`
      : [];
  const byTitle = new Map<string, string>();
  for (const row of found) {
    if (!byTitle.has(row.title)) {
      byTitle.set(row.title, row.externalId);
    }
  }
  const postOf = (ref: string) => inFile(ref) ?? byTitle.get(keyOf(ref)) ?? `missing:${ref}`;
  // Kept for as long as the database finds the same posts: they and the files say it all.
  const all = await keptFor(["all comments", state.files, hashId(JSON.stringify(found))], async () => {
    const dateOf = columnDates(rows.map(({ values }) => values.createdAt));
    // Each comment by the post it's on (its record, however the file named it: by id, by title, or later without the
    // posts file), so the same comment is the same record, and the same words on two posts are two.
    const posted = rows.map(({ values }) => postOf(values.post!.trim()));
    const ids = uniqueIds(rows.map(({ values }, i) => hashId(posted[i]!, values.authorEmail ?? "", values.text!, values.createdAt ?? "")));
    return byDate(rows.map(({ values }, i) => ({ id: ids[i]!, values, postId: posted[i]!, createdAt: dateOf(values.createdAt) })));
  });
  const { items, next } = pageOf(all, cursor, bigPages);
  return {
    items: items.map(
      ({ id, values, postId, createdAt }): FeaturebaseComment => ({
        id,
        content: textHtml(values.text, null),
        postId,
        author: authorOf(values.authorEmail),
        createdAt,
        isPrivate: false,
        inReview: false,
        isSpam: false,
        isDeleted: false,
      }),
    ),
    next,
  };
}

/** The state an import was started with, or a CsvError for one that isn't (it never is: the start writes it). */
function stateOf(state: unknown): CsvImportState {
  const files = (state as CsvImportState | undefined)?.files;
  return files && typeof files === "object" ? { files } : fail("The import has no files.");
}

export const csvSource: ImportSourceDefinition = {
  name: "your CSV files",
  credential: "file",
  // The file is gone or unreadable (CsvError): for good. Storage that doesn't answer: tried again.
  status: (error) => (error instanceof CsvError ? 400 : null),
  // Each reader reads only its own file, once per connection (a page).
  connect: (_key, { state, projectId, bigPages }) => {
    let people: ReturnType<typeof readPeople> | null = null;
    let posts: ReturnType<typeof readPosts> | null = null;
    const peopleOnce = () => (people ??= keptFor(["people", stateOf(state).files.people], () => readPeople(stateOf(state))));
    const postsOnce = () => (posts ??= keptFor(["posts", stateOf(state).files.posts], () => readPosts(stateOf(state))));
    return {
      // The start checks the files itself (imports.start), before it's made.
      checkCredential: async () => undefined,
      checks: { contacts: async () => undefined, feedback: async () => undefined },
      read: {
        admins: async () => [],
        contacts: async (cursor) => pageOf([...(await peopleOnce()).values()], cursor, bigPages),
        contact: async (id) => (id.startsWith("email:") ? leadOf(id.slice("email:".length), await peopleOnce()) : null),
        boards: async () => (await postsOnce()).boards,
        // Copies: a page marks its posts (`held`), and these are kept for the next.
        posts: async () => ({ items: (await postsOnce()).posts.map((post) => ({ ...post })), next: null }),
        // Null: a post an earlier import brought, not in this file.
        voters: async (postId) => {
          const voters = (await postsOnce()).voters.get(postId);
          return voters ? { items: voters, next: null } : null;
        },
        comments: async (cursor) => readComments(stateOf(state), projectId, cursor, await postsOnce(), bigPages),
      },
    };
  },
};
