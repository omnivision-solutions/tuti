import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { APP_URL, portalUrl } from "./env";
import { createProject, signUp } from "./helpers";
import { nextDecision } from "./model";

const csv = (name: string, text: string) => ({ name, mimeType: "text/csv", buffer: Buffer.from(text) });

/** The decision model's answers for a file's columns, each the field given (every option needs a probability). */
const columns = (options: string[], fields: string[]) =>
  Object.fromEntries(fields.map((field, i) => [`column_${i + 1}`, { ...Object.fromEntries([...options, "none"].map((option) => [option, 0.01])), [field]: 0.9 }]));
const PEOPLE = ["email", "name", "company", "property"];
const POSTS = ["id", "title", "details", "board", "status", "createdAt", "authorEmail", "voters", "tags"];

test("Settings → Import & export brings CSV files: each mapped by the AI and corrected, a file with a bad row refused under it, then people, posts and voters across", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const tag = randomUUID().slice(0, 8);
  const slug = `e2e-${tag}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/import-export`);
  await owner.getByRole("radio", { name: "CSV files", exact: true }).check();
  const start = owner.getByRole("button", { name: "Start import" });
  await expect(start).toBeDisabled();

  // The AI maps each file's columns from its header and first rows (matched by this journey's own values).
  const ada = `e2e-ada-${tag}@example.com`;
  const bo = `e2e-bo-${tag}@example.com`;
  const cy = `e2e-cy-${tag}@example.com`;
  await nextDecision(columns(PEOPLE, ["email", "name", "company", "property"]), `"${ada}","${bo}"`);
  const people = owner.getByRole("group", { name: "People" });
  await people.getByLabel("People", { exact: true }).setInputFiles(csv("people.csv", `Email,Name,Company,Plan\n${ada},Ada,Initech,Pro\n${bo},Bo,Initech,Free\n`));
  await expect(people.getByRole("combobox", { name: "Email" })).toContainText("Email");
  await expect(people.getByRole("combobox", { name: "Plan" })).toContainText("Property");
  await expect(people.getByText("Pro, Free")).toBeVisible();
  await expect(people.getByLabel("People", { exact: true })).toHaveAccessibleDescription(/people\.csv/);

  // A posts file with a row without a title: refused under it, as the server says it, and nothing starts.
  const posts = owner.getByRole("group", { name: "Posts" });
  await nextDecision(columns(POSTS, ["title", "details"]), `Broken ${tag}`);
  await posts.getByLabel("Posts", { exact: true }).setInputFiles(csv("posts.csv", `Title,Details\nDark mode,Broken ${tag}\n,No title\n`));
  await expect(posts.getByRole("combobox", { name: "Title" })).toContainText("Title");
  await start.click();
  await expect(posts.getByText(/^The posts file: .*row 3/i)).toBeVisible();
  await expect(posts.getByLabel("Posts", { exact: true })).toBeFocused();
  // Another tool and back: the files, their mappings and the refusal are still there.
  await owner.getByRole("radio", { name: "Nolt", exact: true }).check();
  await expect(posts).toBeHidden();
  await owner.getByRole("radio", { name: "CSV files", exact: true }).check();
  await expect(posts.getByText(/^The posts file: .*row 3/i)).toBeVisible();
  await expect(people.getByRole("combobox", { name: "Plan" })).toContainText("Property");
  await expect(people.getByText(/^The people file/)).toHaveCount(0);

  // A file that isn't a CSV is refused before it's uploaded; removed, it's gone.
  const comments = owner.getByRole("group", { name: "Comments" });
  await comments.getByLabel("Comments", { exact: true }).setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(comments.getByText("Choose a .csv file.", { exact: true })).toBeVisible();
  await comments.getByRole("button", { name: "Remove the comments file" }).click();
  await expect(comments.getByText("Choose a .csv file.", { exact: true })).toHaveCount(0);

  // Removed, its columns go; then the right posts file, its voters a column of addresses; the team leaves its boards out, so both posts come onto one.
  await posts.getByRole("button", { name: "Remove the posts file" }).click();
  await expect(posts.getByRole("list", { name: "Posts columns" })).toHaveCount(0);
  await nextDecision(columns(POSTS, ["title", "details", "board", "voters"]), `Night owls ${tag}`);
  await posts
    .getByLabel("Posts", { exact: true })
    .setInputFiles(csv("posts.csv", `Title,Details,Board,Voters\nDark mode,Night owls ${tag},Ideas,"${ada};${cy}"\nCSV export,Spreadsheets,Bugs,${bo}\n`));
  await expect(posts.getByRole("combobox", { name: "Voters" })).toContainText("Voters' emails");
  await expect(posts.getByText(/^The posts file/)).toHaveCount(0);
  await posts.getByRole("combobox", { name: "Board" }).click();
  await owner.getByRole("option", { name: "Leave out" }).click();
  await expect(posts.getByRole("combobox", { name: "Board" })).toContainText("Leave out");
  const makePublic = posts.getByRole("switch", { name: "Make posts public" });
  await expect(makePublic).not.toBeChecked();
  await makePublic.check();
  await checkpoint(owner, "settings-import-csv-mapped");

  // While the start is checked (held here until the test lets it go), the tools can't be switched.
  let release = () => {};
  let held: Promise<void> | null = new Promise((resolve) => (release = resolve));
  const isStart = (url: string) => new URL(url).pathname.split("/api/trpc/")[1]?.split(",").includes("imports.start") ?? false;
  await owner.route("**/api/trpc/**", async (route) => {
    if (route.request().method() === "POST" && isStart(route.request().url()) && held) {
      const until = held;
      held = null;
      await until;
    }
    await route.continue();
  });
  await start.click();
  await expect(owner.getByRole("button", { name: "Checking the files…" })).toBeDisabled();
  await expect(owner.getByRole("radio", { name: "Nolt", exact: true })).toHaveAttribute("aria-disabled", "true");
  await owner.getByRole("radio", { name: "Nolt", exact: true }).click({ force: true });
  await expect(owner.getByRole("radio", { name: "CSV files", exact: true })).toBeChecked();
  release();
  // Both posts on one board, each with its author's vote and its voters'.
  const status = owner.getByRole("status").filter({ hasText: "CSV files" });
  await expect(status).toContainText("Imported from CSV files. 3 contacts, 1 board, 2 posts, 5 votes brought across.", { timeout: 20_000 });
  await checkpoint(owner, "settings-import-csv-done");

  // Made public: a visitor who isn't signed in sees its posts on the portal.
  const visitor = await browser.newPage({ baseURL: portalUrl(slug) });
  await visitor.goto("/feedback");
  await expect(visitor.getByText("Dark mode", { exact: true })).toBeVisible();
});
