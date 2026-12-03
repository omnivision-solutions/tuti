import { randomUUID } from "node:crypto";

import { checkpoints } from "./checkpoint";
import { APP_URL } from "./env";
import { expect, test } from "./fixtures";
import { apiFor, createProject, holdActions, signUp, trpcRequest } from "./helpers";

test("the team tags a post from its sidebar: picks one, creates one, takes one off by its chip", async ({ browser }, testInfo) => {
  test.setTimeout(60_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  const { number } = await api("/posts", { board: "feature-requests", title: "Dark mode", body: "Easier on the eyes at night." });
  await api("/tags", { name: "Billing" });
  await api("/tags", { name: "Mobile" });

  await team.setViewportSize({ width: 1280, height: 800 });
  await team.goto(`/app/${slug}/p/${number}`);
  const properties = team.getByRole("complementary", { name: "Properties" });
  const tags = properties.getByRole("list", { name: "Tags" });
  // None yet: the row is its button alone.
  await expect(tags).toHaveCount(0);
  await checkpoint(team, "no-tags");

  // Picks one, then makes one from what's typed; the picker stays open for more.
  await properties.getByRole("button", { name: "Add tag" }).click();
  const box = team.getByRole("combobox", { name: "Find or create a tag" });
  const picker = team.getByRole("listbox", { name: "Tags" });
  await expect(picker.getByRole("option")).toHaveText(["Billing", "Mobile"]);
  let saved = trpcRequest(team, "posts.setTags");
  await picker.getByRole("option", { name: "Billing" }).click();
  await saved;
  await expect(picker.getByRole("option", { name: "Billing" })).toHaveAttribute("aria-selected", "true");
  // A name there already, in another case: no "Create".
  await box.fill("billing");
  await expect(picker.getByRole("option")).toHaveText(["Billing"]);
  await box.fill("enter");
  // Filtered as it's typed, with nothing named that: "Create".
  await expect(picker.getByRole("option")).toHaveText(["Create “enter”"]);
  await box.fill("Enterprise");
  // Shown at once; its × waits until it's saved (until then it has no id to take off).
  const release = await holdActions(team);
  await box.press("Enter");
  await expect(tags.getByRole("listitem")).toHaveText(["Billing", "Enterprise"]);
  const removeNew = tags.getByRole("button", { name: "Remove tag “Enterprise”" });
  await expect(removeNew).toBeDisabled();
  await release();
  await expect(removeNew).toBeEnabled();
  await checkpoint(team, "picker", { fullPage: false });
  await team.keyboard.press("Escape");

  // Takes one off by its chip's ×.
  saved = trpcRequest(team, "posts.setTags");
  await tags.getByRole("button", { name: "Remove tag “Billing”" }).click();
  await saved;
  await expect(tags.getByRole("listitem")).toHaveText(["Enterprise"]);

  // Saved: still there once the page is loaded again, and Enterprise is among the project's tags.
  await team.reload();
  await expect(tags.getByRole("listitem")).toHaveText(["Enterprise"]);
  await properties.getByRole("button", { name: "Add tag" }).click();
  await expect(picker.getByRole("option")).toHaveText(["Billing", "Enterprise", "Mobile"]);
  await expect(picker.getByRole("option", { name: "Enterprise" })).toHaveAttribute("aria-selected", "true");
  await team.keyboard.press("Escape");
  await checkpoint(team, "tagged-light");
  await team.emulateMedia({ colorScheme: "dark" });
  await checkpoint(team, "tagged-dark");

  // On a phone, in the properties' folded card.
  await team.setViewportSize({ width: 390, height: 844 });
  await team.getByRole("button", { name: "Show properties" }).click();
  await expect(tags.getByRole("listitem")).toHaveText(["Enterprise"]);
  await checkpoint(team, "phone-dark", { toasts: false });
  await team.emulateMedia({ colorScheme: "light" });
  await checkpoint(team, "phone-light", { toasts: false });
  // Its box at 16px on a phone, so iOS doesn't zoom the page as it takes the focus.
  await properties.getByRole("button", { name: "Add tag" }).click();
  await expect(box).toHaveCSS("font-size", "16px");
  await team.keyboard.press("Escape");

  // More tags than the list shows: ↓ past its edge scrolls it, and Enter picks the one in view.
  await team.setViewportSize({ width: 1280, height: 800 });
  for (let i = 1; i <= 10; i++) {
    await api("/tags", { name: `Zone ${String(i).padStart(2, "0")}` });
  }
  await team.reload();
  await properties.getByRole("button", { name: "Add tag" }).click();
  await expect(picker.getByRole("option")).toHaveCount(13);
  const last = picker.getByRole("option", { name: "Zone 10" });
  await expect(last).not.toBeInViewport();
  for (let i = 0; i < 12; i++) {
    await box.press("ArrowDown");
  }
  await expect(last).toBeInViewport({ ratio: 1 });
  saved = trpcRequest(team, "posts.setTags");
  await box.press("Enter");
  await saved;
  await expect(tags.getByRole("listitem")).toHaveText(["Enterprise", "Zone 10"]);
  await team.keyboard.press("Escape");

  // A long name is cut short in its chip: nothing scrolls sideways, and its × stays in the sidebar.
  const long = await api("/tags", { name: "Enterprise customers in EMEA and APAC" });
  await api(`/posts/${number}/tags`, { add: [long.id] });
  await team.reload();
  const remove = tags.getByRole("button", { name: "Remove tag “Enterprise customers in EMEA and APAC”" });
  for (const width of [1280, 390]) {
    await team.setViewportSize({ width, height: 844 });
    if (width === 390) {
      await team.getByRole("button", { name: "Show properties" }).click();
    }
    await expect(remove).toBeVisible();
    const fits = await properties.evaluate((aside) => aside.scrollWidth <= aside.clientWidth && document.documentElement.scrollWidth <= window.innerWidth);
    expect(fits).toBe(true);
    const [box, side] = [(await remove.boundingBox())!, (await properties.boundingBox())!];
    expect(box.x + box.width).toBeLessThanOrEqual(side.x + side.width);
  }
  await checkpoint(team, "long-tag-phone", { toasts: false });
});
