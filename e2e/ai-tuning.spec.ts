import { randomInt, randomUUID } from "node:crypto";

import type { Page, Route } from "@playwright/test";

import { expect, test } from "./fixtures";
import pg from "pg";

import { checkpoints } from "./checkpoint";
import { APP_URL, CLOUD_URL } from "./env";
import { connectGithub, mergePullRequest } from "./github";
import { createProject, holdActions, isSave, openRefreshing, signUp } from "./helpers";
import { nextDecision, nextDocsAgentAnswer } from "./model";

/** When the project's tuning was last changed, as stored. */
async function changedAt(slug: string): Promise<number> {
  const client = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(`SELECT "tuningUpdatedAt" AS at FROM project WHERE slug = $1`, [slug])).rows[0].at.getTime();
  } finally {
    await client.end();
  }
}

/** The project's saved tuning as stored, or, given values, stored as the API would (any probability, not only whole percents). */
async function stored(slug: string, values?: Record<string, number | string>): Promise<Record<string, unknown>> {
  const client = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await client.connect();
  try {
    if (values) {
      await client.query(`UPDATE project SET "codeChangesTuning" = "codeChangesTuning" || $1::jsonb WHERE slug = $2`, [JSON.stringify(values), slug]);
    }
    return (await client.query(`SELECT "codeChangesTuning" AS t FROM project WHERE slug = $1`, [slug])).rows[0].t;
  } finally {
    await client.end();
  }
}

/** A query on the journeys' database. */
async function query(sql: string, values: unknown[]) {
  const client = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(sql, values)).rows;
  } finally {
    await client.end();
  }
}

// On Tuti's cloud, which sells plans: Advanced tuning is on Business.
test("an owner finds Advanced tuning on Settings → Code changes, where it opens the upgrade prompt until Business, then changes values on its page and resets them", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, CLOUD_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);

  // Advanced tuning is a page of its own, reached from Autopilot's settings. On Free the row looks like any other, says
  // which plan it needs to a screen reader, and opens the upgrade prompt instead of the page.
  await owner.goto(`/app/${slug}/settings/code-changes`);
  const locked = owner.getByRole("button", { name: "Advanced tuning" });
  await expect(locked).toHaveAccessibleDescription("Advanced tuning needs the Business plan.");
  await expect(owner.getByText("Available on Business")).toHaveCount(0);
  // The card's last row: its bottom corners are the card's, so its hover and focus fill stays inside.
  expect(await locked.evaluate((row) => getComputedStyle(row).borderBottomLeftRadius)).not.toBe("0px");
  await locked.click();
  const prompt = owner.getByRole("dialog", { name: "Advanced tuning needs the Business plan." });
  await expect(prompt.getByRole("link", { name: "See plans" })).toHaveAttribute("href", `/app/${slug}/settings/billing`);
  await prompt.getByRole("button", { name: "Not now" }).click();
  await expect(prompt).toBeHidden();
  await expect(owner).toHaveURL(new RegExp(`/app/${slug}/settings/code-changes$`));
  // With no values saved, nothing more is offered there.
  await expect(owner.getByRole("link", { name: "See saved tuning values" })).toHaveCount(0);
  // The page is still at its address (an analysis that ran with tuning links to it): on Free it's shown, not changed.
  // Its address under Settings → AI models, from before it moved, opens it too.
  await owner.goto(`/app/${slug}/settings/ai-models/tuning`);
  await owner.waitForURL(`**/app/${slug}/settings/code-changes/tuning`);
  // The page's title is its only "Advanced tuning": the values are two titled cards of rows.
  await expect(owner.getByRole("heading", { name: "Advanced tuning" })).toHaveCount(1);
  await expect(owner.getByRole("heading", { name: "How sure it must be", level: 2 })).toBeVisible();
  await expect(owner.getByRole("heading", { name: "How much it reads", level: 2 })).toBeVisible();
  // One way back, in the pane's header.
  await expect(owner.getByRole("region", { name: "Advanced tuning" }).getByRole("link", { name: /Code changes/ })).toHaveAttribute("href", `/app/${slug}/settings/code-changes`);
  await expect(owner.getByText("Advanced tuning needs the Business plan.")).toBeVisible();
  await expect(owner.getByRole("link", { name: "See Billing" })).toHaveAttribute("href", `/app/${slug}/settings/billing`);
  await expect(owner.getByRole("spinbutton", { name: "To fix an article" })).toBeDisabled();
  await expect(owner.getByRole("radiogroup", { name: "Thinking" }).getByRole("radio", { name: "Off" })).toBeDisabled();
  await expect(owner.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  await expect(owner.getByRole("button", { name: "Reset to defaults" })).toHaveCount(0);
  // What's behind a label's ⓘ still opens there.
  await owner.locator('[data-slot="setting-row"]', { hasText: "Change shown up front" }).getByRole("button", { name: "More about this setting" }).click();
  await expect(owner.getByText("From 1,000 to 500,000.", { exact: false })).toBeVisible();
  await owner.keyboard.press("Escape");
  await checkpoint(owner, "team-settings-ai-tuning-locked");

  await owner.goto(`/app/${slug}/settings/billing`);
  await owner.getByRole("button", { name: "Upgrade", exact: true }).click();
  await owner.getByRole("button", { name: "Upgrade to Business" }).click();
  await owner.getByRole("button", { name: "Subscribe" }).click();
  await owner.waitForURL(`**/app/${slug}/settings/billing?subscribed=1`);

  // On Business the row is a link to the page: the owner lowers "To fix an article", within the server's range, and sees it changed from the server's.
  await owner.goto(`/app/${slug}/settings/code-changes`);
  await expect(locked).toHaveCount(0);
  await owner.getByRole("link", { name: "Advanced tuning" }).click();
  await owner.waitForURL(`**/app/${slug}/settings/code-changes/tuning`);
  const fix = owner.getByRole("spinbutton", { name: "To fix an article" });
  const deciding = owner.getByRole("spinbutton", { name: "Lookups before deciding" });
  const writing = owner.getByRole("spinbutton", { name: "Lookups before writing" });
  const thinking = owner.getByRole("radiogroup", { name: "Thinking" });
  // The page's one Save, in its header, with "Reset to defaults" beside it: nothing to save or reset yet.
  const save = owner.getByRole("button", { name: "Save changes" });
  const resetAll = owner.getByRole("button", { name: "Reset to defaults" });
  await expect(save).toBeDisabled();
  await expect(resetAll).toBeDisabled();
  await expect(fix).toHaveValue("50");
  await expect(fix).toHaveAttribute("max", "75");
  // Each row is its label and its control: its tradeoff is behind the label's ⓘ; its unit is in the field, read out with its range.
  await expect(owner.getByText("Lower catches more; higher means fewer to review.")).toHaveCount(0);
  await owner.locator('[data-slot="setting-row"]', { hasText: "To fix an article" }).getByRole("button", { name: "More about this setting" }).click();
  await expect(owner.getByText("Lower catches more; higher means fewer to review.")).toBeVisible();
  await owner.keyboard.press("Escape");
  await expect(fix).toHaveAccessibleDescription("How sure it must be % , from 0 to 75");
  await expect(deciding).toHaveAccessibleDescription("1–50");
  await expect(owner.getByRole("spinbutton", { name: "Change shown up front" })).toHaveAccessibleDescription("chars , from 1,000 to 500,000");
  await expect(thinking).toHaveAccessibleDescription("");
  // A value typed and not saved is one "Reset to defaults" puts back too, leaving nothing to save.
  await deciding.fill("7");
  await expect(save).toBeEnabled();
  await expect(resetAll).toBeEnabled();
  await resetAll.click();
  await expect(deciding).toHaveValue("12");
  await expect(save).toBeDisabled();
  await fix.fill("30");
  await save.click();
  await expect(owner.getByText("Advanced tuning saved")).toBeVisible();
  await expect(owner.getByText("Changed from 50%")).toBeVisible();
  await expect(owner.getByText(/^Last changed by Olive Owner/)).toBeVisible();
  await expect(fix).toHaveValue("30");
  await expect(fix).toHaveAccessibleDescription(/Changed from 50%/);
  // After a save, focus is still on Save changes, with nothing left to save (the form starts again from what's stored).
  await expect(save).toBeDisabled();
  await expect(save).toBeFocused();
  await expect(resetAll).toBeEnabled();
  await checkpoint(owner, "team-settings-ai-tuning-changed");
  // On a wide screen each control is beside its label.
  const top = (locator: typeof thinking) => locator.evaluate((element) => element.getBoundingClientRect().top);
  const bottom = (locator: typeof thinking) => locator.evaluate((element) => element.getBoundingClientRect().bottom);
  await owner.setViewportSize({ width: 1440, height: 900 });
  expect(await top(thinking)).toBeLessThan(await bottom(owner.getByText("Thinking", { exact: true })));
  await checkpoint(owner, "team-settings-ai-tuning-wide");
  // On a phone nothing runs off the side; Thinking's options go under its label, a number stays beside its own.
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await top(thinking)) - (await bottom(owner.getByText("Thinking", { exact: true })))).toBeGreaterThanOrEqual(0);
  expect(await top(fix)).toBeLessThan(await bottom(owner.getByText("To fix an article", { exact: true })));
  // The header keeps the way back whole there: "Reset to defaults" shows as "Reset".
  await expect(resetAll.getByText("Reset to defaults")).toBeHidden();
  await expect(resetAll.getByText("Reset", { exact: true })).toBeVisible();
  // Polled: Reset's narrower phone padding eases in (the button's transition), squeezing the label until it has.
  await expect.poll(() => owner.getByRole("region", { name: "Advanced tuning" }).getByRole("link", { name: /Code changes/ }).locator("span").evaluate((label) => label.scrollWidth - label.clientWidth)).toBeLessThanOrEqual(0);
  expect(await owner.locator('[data-slot="pane-body"]').last().evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await checkpoint(owner, "team-settings-ai-tuning-phone");
  await owner.setViewportSize({ width: 1280, height: 720 });

  // Back on a plan without tuning, the values are kept and not used. The row opens the upgrade prompt again, so a link
  // under it leads to the values: shown, not changed.
  await query(`UPDATE project SET "planKey" = NULL WHERE slug = $1`, [slug]);
  await owner.goto(`/app/${slug}/settings/code-changes`);
  await expect(locked).toHaveAccessibleDescription("Advanced tuning needs the Business plan.");
  await checkpoint(owner, "team-settings-autopilot-tuning-kept");
  await owner.getByRole("link", { name: "See saved tuning values" }).click();
  await owner.waitForURL(`**/app/${slug}/settings/code-changes/tuning`);
  await expect(owner.getByText("This project's values are kept but not used; on a plan with Advanced tuning, they're used again.")).toBeVisible();
  await expect(fix).toHaveValue("30");
  await expect(fix).toBeDisabled();
});

// A journey of its own, so each fits a journey's time. A server without plans: every project's tuning applies.
test("an owner resets Advanced tuning's values one by one and all at once; a save leaves what it didn't change as stored, and a number typed with a leading zero is saved as the number", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await owner.goto(`/app/${slug}/settings/code-changes/tuning`);
  const fix = owner.getByRole("spinbutton", { name: "To fix an article" });
  const deciding = owner.getByRole("spinbutton", { name: "Lookups before deciding" });
  const writing = owner.getByRole("spinbutton", { name: "Lookups before writing" });
  const thinking = owner.getByRole("radiogroup", { name: "Thinking" });
  const save = owner.getByRole("button", { name: "Save changes" });
  const resetAll = owner.getByRole("button", { name: "Reset to defaults" });
  // "To fix an article" saved at 30%, off the server's 50%.
  await fix.fill("30");
  await save.click();
  await expect(owner.getByText("Changed from 50%")).toBeVisible();
  await expect(save).toBeDisabled();

  // Reset, then the saved value typed back in: it's the owner's again ("Changed from" back), with nothing to save.
  await owner.getByRole("button", { name: "Reset To fix an article" }).click();
  await expect(owner.getByText("Changed from 50%")).toHaveCount(0);
  await expect(save).toBeEnabled();
  await fix.fill("30");
  await expect(owner.getByText("Changed from 50%")).toBeVisible();
  await expect(save).toBeDisabled();
  expect((await stored(slug))["propose.edit.maybe"]).toBe(0.3);
  await expect(fix).toHaveValue("30");

  // Reset only puts the server's value back in its field; another value typed but not saved stays as typed, and Save
  // saves both together.
  await deciding.fill("6");
  await owner.getByRole("button", { name: "Reset To fix an article" }).click();
  await expect(fix).toHaveValue("50");
  await expect(fix).toBeFocused();
  await expect(owner.getByText("Changed from 50%")).toHaveCount(0);
  await expect(deciding).toHaveValue("6");
  expect((await stored(slug))["propose.edit.maybe"]).toBe(0.3);
  await save.click();
  await expect.poll(() => stored(slug)).toEqual({ "decide.rounds": 6 });
  // The form has started again from what's stored (each save here is followed by something it then shows).
  await expect(deciding).toHaveAccessibleDescription(/Changed from 12/);
  // Thinking is a choice of options: one picked and saved, then its Reset puts the server's back, focus on it.
  await thinking.getByText("High", { exact: true }).click();
  await save.click();
  await expect.poll(async () => (await stored(slug))["decide.reasoning"]).toBe("high");
  await expect(thinking).toHaveAccessibleDescription(/Changed from Off/);
  // On a phone its Reset sits beside the options, all within the card.
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => owner.locator('[data-slot="pane-body"]').last().evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  expect(await thinking.evaluate((group) => group.getBoundingClientRect().right - group.closest('[data-slot="setting-row"]')!.getBoundingClientRect().right)).toBeLessThan(0);
  await checkpoint(owner, "team-settings-ai-tuning-phone-thinking");
  await owner.setViewportSize({ width: 1280, height: 720 });
  await owner.getByRole("button", { name: "Reset Thinking" }).click();
  await expect(thinking.getByRole("radio", { name: "Off" })).toBeChecked();
  await expect(thinking.getByRole("radio", { name: "Off" })).toBeFocused();
  // Reset to defaults, then Save: back to the server's. With nothing left to reset it stays, and keeps focus.
  await resetAll.click();
  await expect(deciding).toHaveValue("12");
  await expect(resetAll).toBeDisabled();
  await expect(resetAll).toBeFocused();
  await save.click();
  await expect.poll(() => stored(slug)).toEqual({});
  await expect(save).toBeDisabled();
  await expect(resetAll).toBeDisabled();

  // A value saved through the API that only rounds to the server's (0.495 shows as 50%): a Save of another field leaves
  // it alone; its Reset, then Save, clears it.
  await stored(slug, { "propose.edit.maybe": 0.495 });
  await owner.reload();
  await expect(fix).toHaveValue("50");
  await expect(owner.getByText("Changed from 50%")).toBeVisible();
  await deciding.fill("7");
  await save.click();
  await expect.poll(async () => (await stored(slug))["decide.rounds"]).toBe(7);
  expect((await stored(slug))["propose.edit.maybe"]).toBe(0.495);
  await expect(deciding).toHaveAccessibleDescription(/Changed from 12/);
  await owner.getByRole("button", { name: "Reset To fix an article" }).click();
  await save.click();
  await expect.poll(async () => (await stored(slug))["propose.edit.maybe"]).toBeUndefined();
  await expect(save).toBeFocused();

  // Changed elsewhere while the page is open (another owner, the API): a Save of another field leaves it as stored, and
  // the form then shows it. The page hears of the change while that save runs (the live stream, held, refreshes the page as
  // it opens): the form keeps what's being saved, locked, until the save's own refresh starts it again.
  const gate = () => {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    return { open, opened };
  };
  const streamOpens = gate();
  await owner.route("**/api/live?*", async (route) => {
    await streamOpens.opened;
    await openRefreshing(route);
  });
  // The page's refreshes: the stream's, rendered with the change, lands once the save is clicked, and shows while the save
  // is still held; the save's waits. (Once the save's refresh is asked for, the stream's shows only with it: the router
  // commits the two together.)
  const [streamRendered, streamLands, saveRefreshAsked, saveRefreshGoes] = [gate(), gate(), gate(), gate()];
  let refreshes = 0;
  const refresh = (url: URL) => url.pathname.endsWith(`/${slug}/settings/code-changes/tuning`) && url.searchParams.has("_rsc");
  const holdRefreshes = async (route: Route) => {
    if (route.request().headers()["next-router-prefetch"]) {
      return route.fallback();
    }
    refreshes += 1;
    if (refreshes === 1) {
      const response = await route.fetch();
      streamRendered.open();
      await streamLands.opened;
      return route.fulfill({ response });
    }
    saveRefreshAsked.open();
    await saveRefreshGoes.opened;
    return route.fallback();
  };
  await owner.route(refresh, holdRefreshes);
  await owner.reload();
  await expect(writing).toHaveValue("10");
  await stored(slug, { "write.rounds": 4 });
  streamOpens.open();
  await streamRendered.opened;
  await deciding.fill("9");
  await expect(save).toBeEnabled();
  const saving = await holdActions(owner);
  await save.click();
  streamLands.open();
  await expect(writing).toHaveValue("4");
  await expect(deciding).toHaveValue("9");
  await expect(owner.getByRole("button", { name: "Saving…" })).toBeDisabled();
  await expect(resetAll).toBeDisabled();
  await saving();
  await saveRefreshAsked.opened;
  await expect(writing).toHaveValue("4");
  await expect(deciding).toHaveValue("9");
  await expect(owner.getByRole("button", { name: "Saving…" })).toBeDisabled();
  await expect(resetAll).toBeDisabled();
  saveRefreshGoes.open();
  await expect(save).toBeDisabled();
  await expect(deciding).toHaveValue("9");
  await expect(writing).toHaveValue("4");
  await owner.unroute(refresh, holdRefreshes);
  expect(await stored(slug)).toMatchObject({ "decide.rounds": 9, "write.rounds": 4 });

  // A number typed with a leading zero is saved as the number: saving again records nothing.
  // Each save waits for its own answer from the server (codeChangesTuning.update, through tRPC), registered before its
  // click once the last save is done (Save is enabled again), so no earlier answer can stand in for it.
  const saved = async () => {
    await expect(save).toBeEnabled();
    return { answer: owner.waitForResponse((response) => new URL(response.url()).pathname.split("/api/trpc/")[1]?.split(",").includes("codeChangesTuning.update") ?? false) };
  };
  await deciding.fill("08");
  const first = await saved();
  // While a save runs "Reset to defaults" waits: the form starts again once saved, and a reset made then would be lost.
  const release = await holdActions(owner);
  await expect(resetAll).toBeEnabled();
  await save.click();
  await expect(resetAll).toBeDisabled();
  await release();
  await first.answer;
  await expect(resetAll).toBeEnabled();
  expect((await stored(slug))["decide.rounds"]).toBe(8);
  // The form starts again showing it as saved, with nothing to save; typed that way again, it's a save of nothing.
  await expect(deciding).toHaveValue("8");
  await expect(save).toBeDisabled();
  await deciding.fill("08");
  const before = await changedAt(slug);
  const second = await saved();
  await save.click();
  await second.answer;
  expect(await changedAt(slug)).toBe(before);
});

// A server without plans: every project's tuning applies.
test("a save of Advanced tuning that fails while another owner's change lands keeps its error and what was typed", async ({ browser }, testInfo) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const deciding = owner.getByRole("spinbutton", { name: "Lookups before deciding" });
  const writing = owner.getByRole("spinbutton", { name: "Lookups before writing" });
  const save = owner.getByRole("button", { name: "Save changes" });
  const failure = owner.getByText("Something went wrong. Try again.");
  const thinking = owner.getByRole("radiogroup", { name: "Thinking" });
  const gate = () => {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    return { open, opened };
  };
  // The live stream, held, refreshes the page as it opens: that refresh is rendered with the other owner's change before the
  // save is clicked, and lands while the save is held; the save then fails.
  const [streamOpens, streamRendered, streamLands, saveFails] = [gate(), gate(), gate(), gate()];
  await owner.route("**/api/live?*", async (route) => {
    await streamOpens.opened;
    await openRefreshing(route);
  });
  const refresh = (url: URL) => url.pathname.endsWith(`/${slug}/settings/code-changes/tuning`) && url.searchParams.has("_rsc");
  const holdRefresh = async (route: Route) => {
    if (route.request().headers()["next-router-prefetch"]) {
      return route.fallback();
    }
    const response = await route.fetch();
    streamRendered.open();
    await streamLands.opened;
    return route.fulfill({ response });
  };
  const failSave = async (route: Route) => {
    if (!isSave(route.request())) {
      return route.fallback();
    }
    await saveFails.opened;
    return route.abort();
  };
  // A value saved through the API that only rounds to the server's (0.495 shows as 50%): its Reset is a change to save.
  await stored(slug, { "propose.edit.maybe": 0.495 });
  await owner.route(refresh, holdRefresh);
  await owner.goto(`/app/${slug}/settings/code-changes/tuning`);
  await expect(writing).toHaveValue("10");
  await stored(slug, { "write.rounds": 3, "decide.reasoning": "low" });
  streamOpens.open();
  await streamRendered.opened;
  await deciding.fill("11");
  await thinking.getByText("High", { exact: true }).click();
  await owner.getByRole("button", { name: "Reset To fix an article" }).click();
  await owner.route("**/api/trpc/**", failSave);
  await save.click();
  streamLands.open();
  await expect(writing).toHaveValue("3");
  await expect(owner.getByRole("button", { name: "Saving…" })).toBeDisabled();
  saveFails.open();
  // The error, what was typed (Thinking's High too, where the other owner picked Low) and the reset stay; a field not
  // typed in shows what's stored.
  await expect(failure).toBeVisible();
  await expect(save).toBeEnabled();
  await expect(deciding).toHaveValue("11");
  await expect(writing).toHaveValue("3");
  await expect(thinking.getByRole("radio", { name: "High" })).toBeChecked();
  await expect(owner.getByText("Changed from 50%")).toHaveCount(0);
  await checkpoints(testInfo)(owner, "team-settings-ai-tuning-save-failed");
  // The next Save saves what was typed and the reset, and leaves the other owner's alone.
  await owner.unroute(refresh, holdRefresh);
  await owner.unroute("**/api/trpc/**", failSave);
  await save.click();
  await expect.poll(() => stored(slug)).toEqual({ "decide.rounds": 11, "write.rounds": 3, "decide.reasoning": "high" });
  await expect(failure).toHaveCount(0);
});

/**
 * Opens the page with its live stream held: each `land()` opens it once, and its refresh, rendered with what's stored by
 * then, lands once the page shows it. The stream then closes and its reconnection waits for the next; meanwhile the page
 * refreshes every 10 seconds, as where a stream keeps failing, so check where it ends up, not that it didn't refresh.
 * `fail()` makes its saves fail.
 */
async function heldTuningPage(owner: Page, slug: string, via: "goto" | "link" = "goto") {
  let open!: () => void;
  let opened = new Promise<void>((resolve) => (open = resolve));
  await owner.route("**/api/live?*", async (route) => {
    await opened;
    opened = new Promise<void>((resolve) => (open = resolve));
    // What the stream says as it opens; `retry` reconnects it at once after it ends.
    await route.fulfill({ contentType: "text/event-stream", body: "retry: 1\nevent: ready\ndata: {}\n\n" });
  });
  const failSave = (route: Route) => (isSave(route.request()) ? route.abort() : route.fallback());
  if (via === "goto") {
    await owner.goto(`/app/${slug}/settings/code-changes/tuning`);
  } else {
    // A client navigation: React mounts the fields itself, rather than hydrating the server's.
    await owner.goto(`/app/${slug}/settings/code-changes`);
    await owner.getByRole("link", { name: "Advanced tuning" }).click();
    await owner.waitForURL(`**/app/${slug}/settings/code-changes/tuning`);
  }
  await expect(owner.getByRole("spinbutton", { name: "Lookups before writing" })).toBeVisible();
  return {
    fail: () => owner.route("**/api/trpc/**", failSave),
    succeed: () => owner.unroute("**/api/trpc/**", failSave),
    land: () => open(),
  };
}

// A server without plans: every project's tuning applies.
test("after a failed save of Advanced tuning and another owner's change, Save compares with what's stored now", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const deciding = owner.getByRole("spinbutton", { name: "Lookups before deciding" });
  const writing = owner.getByRole("spinbutton", { name: "Lookups before writing" });
  const save = owner.getByRole("button", { name: "Save changes" });
  const page = await heldTuningPage(owner, slug);
  await deciding.fill("11");
  await page.fail();
  await save.click();
  await expect(owner.getByText("Something went wrong. Try again.")).toBeVisible();
  await stored(slug, { "decide.rounds": 13, "decide.reasoning": "low" });
  page.land();
  // The field keeps what was typed; typed back to what the page first showed, it's still a change from what's stored.
  await expect(owner.getByText("Changed from 12")).toBeVisible();
  await expect(deciding).toHaveValue("11");
  await deciding.fill("12");
  await expect(save).toBeEnabled();
  // Untouched fields show what's stored: the next save leaves the other owner's Thinking alone.
  await expect(writing).toHaveValue("10");
  await expect(owner.getByRole("radiogroup", { name: "Thinking" }).getByRole("radio", { name: "Low" })).toBeChecked();
  await page.succeed();
  await save.click();
  await expect.poll(() => stored(slug)).toEqual({ "decide.reasoning": "low" });
});

// A server without plans: every project's tuning applies.
test("reached through its link, a kept Advanced tuning form shows another owner's number in a field not typed in, and the next save leaves it", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const deciding = owner.getByRole("spinbutton", { name: "Lookups before deciding" });
  const writing = owner.getByRole("spinbutton", { name: "Lookups before writing" });
  const save = owner.getByRole("button", { name: "Save changes" });
  const page = await heldTuningPage(owner, slug, "link");
  await deciding.fill("11");
  await page.fail();
  await save.click();
  await expect(owner.getByText("Something went wrong. Try again.")).toBeVisible();
  await stored(slug, { "write.rounds": 3 });
  page.land();
  await expect(writing).toHaveValue("3");
  await expect(deciding).toHaveValue("11");
  await page.succeed();
  await save.click();
  await expect.poll(() => stored(slug)).toEqual({ "decide.rounds": 11, "write.rounds": 3 });
});

// A server without plans: every project's tuning applies.
test("what's typed in Advanced tuning before the page's scripts load stays a change to save", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const deciding = owner.getByRole("spinbutton", { name: "Lookups before deciding" });
  let load!: () => void;
  const loaded = new Promise<void>((resolve) => (load = resolve));
  await owner.route("**/_next/static/chunks/**/*.js", async (route) => {
    await loaded;
    await route.fallback();
  });
  await owner.goto(`/app/${slug}/settings/code-changes/tuning`, { waitUntil: "commit" });
  await deciding.fill("11");
  await owner.getByRole("radiogroup", { name: "Thinking" }).getByText("High", { exact: true }).click();
  load();
  await expect(owner.getByRole("button", { name: "Save changes" })).toBeEnabled();
  await expect(deciding).toHaveValue("11");
  await expect(owner.getByRole("radiogroup", { name: "Thinking" }).getByRole("radio", { name: "High" })).toBeChecked();
});

// A server without plans: every project's tuning applies. Either way the form stops holding the page as it goes.
for (const save of ["failed", "still saving"] as const) {
  test(`a page that goes read-only with a save of Advanced tuning ${save} shows what's stored, reset rows included`, async ({ browser }) => {
    const slug = `e2e-${randomUUID().slice(0, 8)}`;
    const owner = await signUp(browser, APP_URL, "Olive Owner");
    await createProject(owner, "Acme", slug);
    await stored(slug, { "propose.edit.maybe": 0.495 });
    // The stream's refresh is fetched before Save (one asked for during a save waits for it) and lands after.
    let fetched!: () => void;
    const refreshFetched = new Promise<void>((resolve) => (fetched = resolve));
    let land!: () => void;
    const landed = new Promise<void>((resolve) => (land = resolve));
    await owner.route(
      (url) => url.pathname.endsWith(`/${slug}/settings/code-changes/tuning`) && url.searchParams.has("_rsc"),
      async (route) => {
        if (route.request().headers()["next-router-prefetch"]) {
          return route.fallback();
        }
        const response = await route.fetch();
        fetched();
        await landed;
        return route.fulfill({ response });
      },
    );
    const page = await heldTuningPage(owner, slug);
    await owner.getByRole("button", { name: "Reset To fix an article" }).click();
    await expect(owner.getByText("Changed from 50%")).toHaveCount(0);
    // Made an admin while another owner changes a value: the refresh shows the cards read-only, the reset not saved.
    await query(`UPDATE team_member SET role = 'ADMIN' WHERE "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);
    await stored(slug, { "write.rounds": 3 });
    page.land();
    await refreshFetched;
    if (save === "failed") {
      await page.fail();
      await owner.getByRole("button", { name: "Save changes" }).click();
      await expect(owner.getByText("Something went wrong. Try again.")).toBeVisible();
    } else {
      // Held to the end.
      await holdActions(owner);
      await owner.getByRole("button", { name: "Save changes" }).click();
      await expect(owner.getByRole("button", { name: "Saving…" })).toBeDisabled();
    }
    land();
    await expect(owner.getByRole("spinbutton", { name: "Lookups before writing" })).toBeDisabled();
    await expect(owner.getByRole("spinbutton", { name: "Lookups before writing" })).toHaveValue("3");
    await expect(owner.getByText("Changed from 50%")).toBeVisible();
  });
}

// A server without plans: every project's tuning applies.
test("a page that goes read-only with only the owner's role changed drops a reset not saved, and its cards follow later changes", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await stored(slug, { "propose.edit.maybe": 0.495 });
  const page = await heldTuningPage(owner, slug);
  await owner.getByRole("button", { name: "Reset To fix an article" }).click();
  await expect(owner.getByText("Changed from 50%")).toHaveCount(0);
  // Made an admin, nothing stored changed: the cards show what's stored, the reset not saved gone.
  await query(`UPDATE team_member SET role = 'ADMIN' WHERE "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug]);
  page.land();
  await expect(owner.getByRole("spinbutton", { name: "To fix an article" })).toBeDisabled();
  await expect(owner.getByText("Changed from 50%")).toBeVisible();
  // An owner again, still nothing stored changed: the value is theirs to reset again, with nothing to save.
  const role = (to: string) => query(`UPDATE team_member SET role = $2 WHERE "projectId" = (SELECT id FROM project WHERE slug = $1)`, [slug, to]);
  await role("OWNER");
  page.land();
  await expect(owner.getByRole("spinbutton", { name: "To fix an article" })).toBeEnabled();
  await expect(owner.getByText("Changed from 50%")).toBeVisible();
  await expect(owner.getByRole("button", { name: "Reset To fix an article" })).toBeVisible();
  await expect(owner.getByRole("button", { name: "Save changes" })).toBeDisabled();
  // An admin again, then another owner's change, in a later refresh: every card shows it, Thinking too.
  await role("ADMIN");
  await stored(slug, { "write.rounds": 3, "decide.reasoning": "low" });
  page.land();
  await expect(owner.getByRole("spinbutton", { name: "Lookups before writing" })).toHaveValue("3");
  await expect(owner.getByRole("radiogroup", { name: "Thinking" }).getByRole("radio", { name: "Low" })).toBeChecked();
});

// A server without plans: every project's tuning applies.
test("a failed save of Advanced tuning loses its error once there's nothing left to save: another owner left nothing saved, or saved what's then typed", async ({ browser }) => {
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const deciding = owner.getByRole("spinbutton", { name: "Lookups before deciding" });
  const writing = owner.getByRole("spinbutton", { name: "Lookups before writing" });
  const save = owner.getByRole("button", { name: "Save changes" });
  const resetAll = owner.getByRole("button", { name: "Reset to defaults" });
  const failure = owner.getByText("Something went wrong. Try again.");
  const off = owner.getByRole("radiogroup", { name: "Thinking" }).getByRole("radio", { name: "Off" });
  await stored(slug, { "write.rounds": 4, "decide.reasoning": "low" });
  const page = await heldTuningPage(owner, slug);
  await expect(writing).toHaveValue("4");
  // A saved value reset and another typed; the save fails, and another owner then clears every value.
  await owner.getByRole("button", { name: "Reset Lookups before writing" }).click();
  await deciding.fill("11");
  await page.fail();
  await save.click();
  await expect(failure).toBeVisible();
  await query(`UPDATE project SET "codeChangesTuning" = '{}'::jsonb WHERE slug = $1`, [slug]);
  page.land();
  await expect(off).toBeChecked();
  await expect(writing).toHaveValue("10");
  await expect(deciding).toHaveValue("11");
  await expect(failure).toBeVisible();
  // The reset went with what it reset: saved again meanwhile, the value shows as saved, then cleared again.
  await stored(slug, { "write.rounds": 6 });
  page.land();
  await expect(writing).toHaveValue("6");
  await query(`UPDATE project SET "codeChangesTuning" = '{}'::jsonb WHERE slug = $1`, [slug]);
  page.land();
  await expect(writing).toHaveValue("10");
  // "Reset to defaults" puts back what was typed; with nothing saved, there's nothing left to save or reset, nor an error.
  await expect(resetAll).toBeEnabled();
  await resetAll.click();
  await expect(deciding).toHaveValue("12");
  await expect(save).toBeDisabled();
  await expect(resetAll).toBeDisabled();
  await expect(failure).toHaveCount(0);
  // Typed again and failing again while another owner saves 10; stepped up onto it, the field has nothing to save, nor
  // an error, and keeps the keyboard.
  await deciding.fill("9");
  await save.click();
  await expect(failure).toBeVisible();
  await stored(slug, { "decide.rounds": 10 });
  page.land();
  await expect(owner.getByText("Changed from 12")).toBeVisible();
  await expect(failure).toBeVisible();
  await deciding.press("ArrowUp");
  await expect(deciding).toHaveValue("10");
  await expect(failure).toHaveCount(0);
  await expect(save).toBeDisabled();
  await expect(deciding).toBeFocused();
  await deciding.press("ArrowUp");
  await expect(deciding).toHaveValue("11");
});

// A server without plans: every project's tuning applies.
test("an analysis that ran with the project's tuning says so on its activity page: a link to it for the owner, the words for a member", async ({ browser }) => {
  const id = randomUUID().slice(0, 8);
  const number = randomInt(1_000, 1_000_000);
  const slug = `e2e-${id}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  await stored(slug, { "propose.edit.maybe": 0.3 });
  const installationId = await connectGithub(owner, slug);

  // Users don't see it and the docs agent finds nothing: nothing to do, analysed with the project's values all the same.
  const pr = `Refactor the theme code ${id}`;
  await nextDecision({ audience: { users: 0.05, internal: 0.9, dependencies: 0.03, repository_docs: 0.02 } }, pr);
  await nextDocsAgentAnswer(number, {});
  await mergePullRequest(installationId, { number, title: pr, files: [{ filename: "src/theme.ts", patch: "+export const themes = [];" }] });
  const changeOf = async () =>
    (await query(`SELECT c.id, c.state FROM code_change c JOIN project p ON p.id = c."projectId" WHERE p.slug = $1 AND c.number = $2`, [slug, number]))[0] as
      | { id: string; state: string }
      | undefined;
  await expect.poll(async () => (await changeOf())?.state).toBe("NOTHING_TO_DO");
  const activity = `/app/${slug}/code-changes/activity/${(await changeOf())!.id}`;

  await owner.goto(activity);
  await expect(owner.getByText("Ran with this project's tuning: To fix an article")).toBeVisible();
  await expect(owner.getByRole("link", { name: "Ran with this project's tuning" })).toHaveAttribute("href", `/app/${slug}/settings/code-changes/tuning`);

  // A member reads which values, with no link (Settings is for owners and admins).
  const member = await signUp(browser, APP_URL, "Mo Member");
  await query(
    `INSERT INTO team_member (id, "projectId", "userId", role) SELECT gen_random_uuid()::text, p.id, u.id, 'MEMBER' FROM project p, "user" u WHERE p.slug = $1 AND u.email = $2`,
    [slug, member.email],
  );
  await member.goto(activity);
  await expect(member.getByText("Ran with this project's tuning: To fix an article")).toBeVisible();
  await expect(member.getByRole("link", { name: "Ran with this project's tuning" })).toHaveCount(0);

  // An admin sees the values and that they aren't theirs to change: no Save, no resets.
  const admin = await signUp(browser, APP_URL, "Ada Admin");
  await query(
    `INSERT INTO team_member (id, "projectId", "userId", role) SELECT gen_random_uuid()::text, p.id, u.id, 'ADMIN' FROM project p, "user" u WHERE p.slug = $1 AND u.email = $2`,
    [slug, admin.email],
  );
  await admin.goto(`/app/${slug}/settings/code-changes/tuning`);
  await expect(admin.getByText("Only owners change these.").filter({ visible: true })).toHaveCount(1);
  await expect(admin.getByRole("spinbutton", { name: "To fix an article" })).toHaveValue("30");
  await expect(admin.getByRole("spinbutton", { name: "To fix an article" })).toBeDisabled();
  await expect(admin.getByText("Changed from 50%")).toBeVisible();
  await expect(admin.getByRole("button", { name: /Reset|Save changes/ })).toHaveCount(0);
});
