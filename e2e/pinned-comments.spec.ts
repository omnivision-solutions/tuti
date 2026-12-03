import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { APP_URL, portalUrl } from "./env";
import { apiFor, createProject, holdActions, newPerson, signUp } from "./helpers";

test("the team pins a comment on a post's page: it goes first, labelled Pinned; Unpin puts it back in its place; readers on the portal see it first, labelled Pinned too", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  await api("/posts", { board: "feature-requests", title: "Export reports to CSV" });
  await api("/posts/1/comments", { body: "Any news on this?" });
  const { id: answerId } = await api("/posts/1/comments", { body: "This shipped in 2.4: turn it on under Reports." });

  await team.goto(`/app/${slug}/p/1`);
  const comments = team.getByRole("region", { name: "Comments" });
  const first = comments.getByRole("listitem").first();
  const answer = comments.getByRole("listitem").filter({ hasText: "This shipped in 2.4" });
  await expect(first).toContainText("Any news on this?");

  await answer.getByRole("button", { name: "Actions for Olive Owner's comment" }).click();
  await team.getByRole("menuitem", { name: "Pin" }).click();
  await expect(team.getByText("Comment pinned")).toBeVisible();
  await expect(first).toContainText("This shipped in 2.4");
  await expect(first).toContainText("Pinned");
  await checkpoint(team, "pinned-desktop", { fullPage: false });
  await team.setViewportSize({ width: 390, height: 844 });
  await answer.scrollIntoViewIfNeeded();
  await checkpoint(team, "pinned-phone", { fullPage: false });

  // The save held till the menu has closed and given its ⋯ the focus back: the refresh that moves the comment comes after.
  const answerMenu = answer.getByRole("button", { name: "Actions for Olive Owner's comment" });
  await answerMenu.click();
  let release = await holdActions(team);
  await team.getByRole("menuitem", { name: "Unpin" }).click();
  await expect(answerMenu).toBeFocused();
  await release();
  await expect(team.getByText("Comment unpinned")).toBeVisible();
  await expect(first).toContainText("Any news on this?");
  await expect(comments.getByText("Pinned", { exact: true })).toHaveCount(0);
  // Its ⋯ keeps the focus, though the comment moved back to its place.
  await expect(answerMenu).toBeFocused();

  // A teammate pins it meanwhile (here through the API): Pin on another from this page, not yet refreshed, is refused,
  // and the page then shows their pin.
  await api("/posts/1/pinned-comment", { comment: answerId });
  const otherMenu = comments.getByRole("listitem").filter({ hasText: "Any news on this?" }).getByRole("button", { name: "Actions for Olive Owner's comment" });
  await otherMenu.click();
  release = await holdActions(team);
  await team.getByRole("menuitem", { name: "Pin" }).click();
  await expect(otherMenu).toBeFocused();
  await release();
  await expect(team.getByText("The pinned comment changed since: look at it again")).toBeVisible();
  await expect(first).toContainText("This shipped in 2.4");
  await expect(first).toContainText("Pinned");
  await expect(otherMenu).toBeFocused();

  // A reader on the portal: the pinned answer first (though it's the newer), labelled; no ⋯ to pin with.
  const reader = await newPerson(browser, portalUrl(slug));
  await reader.goto("/feedback/feature-requests/1");
  const thread = reader.getByRole("region", { name: "Comments" });
  await expect(thread.getByRole("listitem").first()).toContainText("This shipped in 2.4");
  await expect(thread.getByRole("listitem").first()).toContainText("Pinned");
  await expect(thread.getByRole("button", { name: /^Actions for/ })).toHaveCount(0);
  for (const colorScheme of ["light", "dark"] as const) {
    await reader.emulateMedia({ colorScheme });
    await reader.setViewportSize({ width: 1280, height: 900 });
    await thread.scrollIntoViewIfNeeded();
    await checkpoint(reader, `portal-pinned-desktop-${colorScheme}`, { fullPage: false });
    await reader.setViewportSize({ width: 390, height: 844 });
    await thread.scrollIntoViewIfNeeded();
    await checkpoint(reader, `portal-pinned-phone-${colorScheme}`, { fullPage: false });
  }
});
