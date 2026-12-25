import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

import { matches } from "./e2e-names.mjs";

const script = fileURLToPath(new URL("./e2e-names.mjs", import.meta.url));
const lines = (source: string, name: string) => matches(source, name).map((m) => m.line);

test("a name answers substring, regex and template locators, never an exact one for another name", () => {
  const source = [
    'page.getByRole("button", { name: "Edit" })',
    'page.getByRole("button", { name: "Edit", exact: true })',
    "page.getByText(/^edit cov/i)",
    "page.getByRole(\"link\", { name: `Edit ${what}` })",
    'page.getByRole("button", { name: "Save" })',
    'page.getByRole("tab", { name: "Ed" })',
    "rows.filter({ hasText: /.*/ })",
    'page.getByText("Edit cover", { exact: true })',
  ].join("\n");
  expect(lines(source, "Edit cover")).toEqual([1, 3, 4, 6, 8]);
});

test("a call split over lines counts, at the line of its text", () => {
  expect(lines('page.getByText(\n  "Edit",\n)\npage.getByRole("button", {\n  name: "Edit cover",\n  exact: true,\n})', "Edit cover")).toEqual([2, 5]);
});

test("a name handed to a helper is listed where it's handed over", () => {
  const source = 'const column = (name: string) => team.getByRole("region", { name });\nawait expect(column("Planned")).toBeVisible();\nawait open("Shipped");';
  expect(lines(source, "Planned this quarter")).toEqual([2]);
});

test("a name kept in a list is found, first or last", () => {
  const source = 'for (const part of ["Contacts", "Feedback"])\n  await box(new RegExp(`^${part}`));\nconst tabs = ["Feedback", "Contacts"];';
  expect(lines(source, "Contacts and companies")).toEqual([1, 3]);
});

test("a name kept in a variable or a template is found where it's written", () => {
  const source = 'const name = "Planned";\nawait page.getByRole("region", { name });\ncolumn(`Planned`);\nconst article = `Planned ${id}`;\nconst other = `Shipped ${id}`;';
  expect(lines(source, "Planned this quarter")).toEqual([1, 3, 4]);
});

test("a role, key or selector isn't a name", () => {
  const source = 'page.getByRole("link", { name: "Save" });\npage.keyboard.press("Enter");\npage.locator("form");\nopen("Edit");';
  expect(lines(source, "Edit link form, then Enter")).toEqual([4]);
});

test("a name after a role or a short text on the same line is found", () => {
  const source = 'drag(page.getByTestId("card"), "Edit");\npage.getByRole("button", { name: saveName }); await open("Edit");\nfill("a", "Edit");';
  expect(lines(source, "Edit cover")).toEqual([1, 2, 3]);
});

test("a regex handed to a helper or kept in a list is judged like a locator's", () => {
  const source = 'await openView(owner, /^Closed/).click();\nfor (const name of [/^New post/, /^Roadmap$/]) pick(name);\nconst slug = title.replace(/\\s+/g, "-");\nawait expect(page).toHaveURL(/closed/i);';
  expect(lines(source, "Closed by me")).toEqual([1]);
  expect(lines(source, "New post from email")).toEqual([2]);
});

test("quotes and slashes inside a regex or a comment don't hide what follows", () => {
  expect(lines("page.getByText(/Bob's post/); open('Edit'); // it's\nexpect(url).toMatch(/\\/p\\/[^/]+$/);\npage.getByText(/[/] or edit/i);", "Edit cover")).toEqual([1]);
});

test("control characters in a journey don't reach the terminal", () => {
  expect(matches('page.getByText("Edit") // \u001b[2J', "Edit cover")).toEqual([{ line: 1, text: 'page.getByText("Edit") // �[2J' }]);
});

test("an exact template that the name can fill is listed", () => {
  expect(lines('page.getByRole("link", { name: `More in ${collection}`, exact: true })', "More in Guides")).toEqual([1]);
});

test("a regex that can't be judged is listed", () => {
  expect(lines("page.getByText(/(/)", "Edit cover")).toEqual([1]);
});

test("a journey that doesn't parse is named, and the others are still read", () => {
  const root = mkdtempSync(join(tmpdir(), "e2e-names-"));
  mkdirSync(join(root, "e2e"));
  writeFileSync(join(root, "e2e/half.spec.ts"), 'page.getByRole("button", { name: "Edit cover"');
  writeFileSync(join(root, "e2e/whole.spec.ts"), 'page.getByRole("button", { name: "Edit" });');
  const output = execFileSync(process.execPath, [script, "Edit cover"], { cwd: root, encoding: "utf8" });
  expect(output).toContain("e2e/half.spec.ts: NOT CHECKED");
  expect(output).toContain("e2e/whole.spec.ts: 1");
});

test("run where there are no journeys, it fails instead of finding nothing", () => {
  expect(() => execFileSync(process.execPath, [script, "Edit cover"], { cwd: mkdtempSync(join(tmpdir(), "e2e-names-")), stdio: "pipe" })).toThrow("repository's root");
});
