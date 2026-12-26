import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { APP_URL, portalUrl } from "./env";
import { apiFor, callsTrpc, createProject, signUp, trpcRequest } from "./helpers";
import { modelRequests, nextDecision, nextModelReply } from "./model";

test.use({ viewport: { width: 1440, height: 900 } });

/** The decision model's answer, asked before a customer's message is translated: it needs translating. */
const needsTranslation = (match: string) => nextDecision({ needs_translation: 0.99, own_words: 0.99 }, match);

/** The model's answer to a translation request: the language it says (when asked) and the one segment's text. */
const translated = (text: string, language?: string) => JSON.stringify({ ...(language && { language }), segments: { "1": text } });

test("Settings → Languages: Translate conversations off and on, and the team language saved as it's picked, by mouse or keyboard", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);

  // On by default, turned off and on again there; the team language is English.
  await owner.goto(`/app/${slug}/settings/languages`);
  const translate = owner.getByRole("switch", { name: "Translate conversations" });
  await expect(translate).toBeChecked();
  await expect(owner.getByRole("combobox", { name: "Team language" })).toContainText("English");
  await translate.click();
  await expect(owner.getByText("Translation off")).toBeVisible();
  await expect(translate).not.toBeChecked();
  await expect(translate).toBeEnabled();
  await translate.click();
  await expect(owner.getByText("Translation on")).toBeVisible();
  await expect(translate).toBeChecked();
  // Saved: the switch takes clicks again.
  await expect(translate).toBeEnabled();
  await checkpoint(owner, "settings-translation-on");
  // On a phone nothing is wider than the window.
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect(translate).toBeVisible();
  const paneBody = owner.locator('[data-slot="pane-body"]').last();
  expect(await paneBody.evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await checkpoint(owner, "settings-translation-on-phone");
  await owner.setViewportSize({ width: 1440, height: 900 });
  // The team language is saved as it's picked.
  const language = owner.getByRole("combobox", { name: "Team language" });
  for (const name of ["Deutsch", "English"]) {
    await language.click();
    await owner.getByRole("option", { name }).click();
    await expect(owner.getByText("Team language saved").last()).toBeVisible();
    await expect(language).toBeEnabled();
    await owner.reload();
    await expect(language).toContainText(name);
  }
  // Picked with the keyboard: once it's saved and the page's refresh is in (the select read-only until then), focus is still on it.
  await language.focus();
  await owner.keyboard.press("Enter");
  await owner.keyboard.type("Deutsch");
  await owner.keyboard.press("Enter");
  await expect(owner.getByText("Team language saved").last()).toBeVisible();
  await expect(language).not.toHaveAttribute("aria-readonly");
  await expect(language).toContainText("Deutsch");
  await expect(language).toBeFocused();
});

test("a German conversation: the customer's message read in English, the reply previewed and sent in German", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);

  // Its own words, so journeys side by side don't take each other's replies.
  const german = `Der Export-Knopf auf der Berichtsseite tut nichts (${slug}).`;
  const english = `The export button on the reports page does nothing (${slug}).`;
  await needsTranslation(slug);
  await nextModelReply(translated(english, "de"), slug);
  await api("/conversations", { email: `e2e-kai-${slug}@example.com`, body: german });

  await owner.goto(`/app/${slug}/inbox/1`);
  const messages = owner.getByRole("list", { name: "Messages" });
  // In the team's language, with where it came from.
  await expect(messages).toContainText(english);
  await expect(messages).toContainText("Translated from Deutsch");
  await expect(messages).not.toContainText(german);
  // Its subject, made from that message, in the team's language too: the header's and the tab's.
  await expect(owner).toHaveTitle(/The export button on the reports page/);
  await checkpoint(owner, "translated-message");
  await messages.getByRole("button", { name: "Show original" }).click();
  await expect(messages).toContainText(german);
  await expect(messages.getByRole("button", { name: "Show translation" })).toBeVisible();

  // The reply, written in English, previewed in German under it before it's sent.
  const reply = `Thanks! A fix is on its way (${slug}).`;
  const inGerman = `Danke! Eine Lösung ist unterwegs (${slug}).`;
  await nextModelReply(translated(inGerman), reply);
  const previewing = trpcRequest(owner, "conversations.translateReply");
  await owner.getByRole("textbox", { name: "Reply" }).fill(reply);
  await previewing;
  const preview = owner.locator(".inbox-reply-translation");
  await expect(preview).toContainText("They'll get it in Deutsch");
  await expect(preview).toContainText(inGerman);
  await checkpoint(owner, "reply-preview");
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect(preview).toBeVisible();
  await checkpoint(owner, "reply-preview-phone");
  await owner.setViewportSize({ width: 1440, height: 900 });

  // A preview in a language that's no longer theirs (sent here as French, as if they'd written in it since): refused,
  // said so, and the preview asked for again.
  await owner.route("**/*", (route) => {
    const request = route.request();
    return new URL(request.url()).pathname.split("/api/trpc/")[1]?.split(",").includes("conversations.reply")
      ? route.fallback({ postData: request.postData()?.replace('"language":"de"', '"language":"fr"') })
      : route.fallback();
  });
  await nextModelReply(translated(inGerman), reply);
  const askedAgain = trpcRequest(owner, "conversations.translateReply");
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await expect(owner.getByText("Their language changed since this preview: check the new one, then send again.")).toBeVisible();
  await askedAgain;
  await owner.unroute("**/*");
  await expect(preview).toContainText(inGerman);

  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await expect(owner.getByText("Sent", { exact: true })).toBeVisible();
  // The team's own words shown, "Sent in Deutsch", and what the customer got a click away.
  const sent = messages.getByRole("listitem").last();
  await expect(sent).toContainText(reply);
  await expect(sent).toContainText("Sent in Deutsch");
  await expect(preview).toBeHidden();
  await checkpoint(owner, "sent-in-german");
  await sent.getByRole("button", { name: "Show translation" }).click();
  await expect(sent).toContainText(inGerman);
  await owner.setViewportSize({ width: 390, height: 844 });
  await checkpoint(owner, "sent-in-german-phone");
  await owner.setViewportSize({ width: 1440, height: 900 });

  // A reply that can't be translated (the model's answers fail its checks, twice) isn't sent until the team chooses
  // "Send in English": then it goes as written.
  const untranslatable = `Could you send a screenshot (${slug})?`;
  await nextModelReply("Not a translation", untranslatable);
  await nextModelReply("Not a translation", untranslatable);
  await owner.getByRole("textbox", { name: "Reply" }).fill(untranslatable);
  await expect(preview).toContainText("Couldn't translate it into Deutsch");
  await checkpoint(owner, "reply-not-translated");
  await preview.getByRole("button", { name: "Send in English" }).click();
  await expect(messages.getByRole("listitem").last()).toContainText(untranslatable);
  await expect(messages.getByRole("listitem").last()).not.toContainText("Sent in");
  await expect(preview).toBeHidden();

  // A page loaded before the project translated: a reply that can't be translated is refused, and the page comes back
  // with the preview box and its "Send in English".
  await api("/support", { translate: false }, "PATCH");
  await owner.reload();
  await api("/support", { translate: true }, "PATCH");
  const late = `Is it working now (${slug})?`;
  // Refused on send (asked twice); the page then shows that failure, without asking again.
  await nextModelReply("Not a translation", late);
  await nextModelReply("Not a translation", late);
  await owner.getByRole("textbox", { name: "Reply" }).fill(late);
  await expect(preview).toBeHidden();
  // Refused, the reply box reads their language for its "Send in English".
  const [sending, reading] = [trpcRequest(owner, "conversations.reply"), trpcRequest(owner, "inbox.language")];
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await Promise.all([sending, reading]);
  await expect(preview).toContainText("Couldn't translate it into Deutsch");
  // Why, without the API's advice to send it untranslated (the button beside it does that).
  await expect(preview).not.toContainText("Send it untranslated");
  await preview.getByRole("button", { name: "Send in English" }).click();
  await expect(messages.getByRole("listitem").last()).toContainText(late);
  await expect(preview).toBeHidden();
  // The send's two asks only: the page that came back showed its failure without paying for another.
  expect((await modelRequests()).filter((request) => request.user.includes(late))).toHaveLength(2);

  // A list in the reply is a list in its preview too, as the customer will get it.
  const steps = `Steps (${slug}):`;
  await nextModelReply(translated(`Schritte (${slug}):<br/>- Berichte öffnen<br/>- Export wählen`), steps);
  await owner.getByRole("textbox", { name: "Reply" }).fill(`${steps}\n- Open Reports\n- Pick Export`);
  await expect(preview.locator("ul > li")).toHaveText(["Berichte öffnen", "Export wählen"]);

  // Sent before its preview is back, a reply waits for it: translated, and paid for, once. One whose preview
  // fails (the connection dropped before it reached the server) is translated as it's sent.
  for (const [text, dropped] of [[`One more thing (${slug}).`, false], [`And another (${slug}).`, true]] as const) {
    await nextModelReply(translated(`Noch etwas (${slug}).`), text);
    let letGo!: () => void;
    const held = new Promise<void>((resolve) => (letGo = resolve));
    let asked!: () => void;
    const previewed = new Promise<void>((resolve) => (asked = resolve));
    await owner.route("**/*", async (route) => {
      if (!callsTrpc(route.request(), "conversations.translateReply")) {
        return route.fallback();
      }
      const response = dropped ? undefined : await route.fetch();
      asked();
      await held;
      await (response ? route.fulfill({ response }) : route.abort());
    });
    await owner.getByRole("textbox", { name: "Reply" }).fill(text);
    await previewed;
    await owner.getByRole("button", { name: "Send", exact: true }).click();
    await expect(owner.getByRole("button", { name: "Sending…" })).toBeVisible();
    letGo();
    await expect(sent).toContainText(text);
    await expect(sent).toContainText("Sent in Deutsch");
    expect((await modelRequests()).filter((request) => request.user.includes(text))).toHaveLength(1);
    await owner.unroute("**/*");
  }
});

test("a customer's message that couldn't be translated shows as written, with Try again", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/support", { translate: true }, "PATCH");

  const german = `Ich kann mich seit gestern nicht mehr anmelden (${slug}).`;
  const english = `I haven't been able to sign in since yesterday (${slug}).`;
  // Its translation fails its checks, twice.
  await needsTranslation(slug);
  await nextModelReply("Not a translation", slug);
  await nextModelReply("Not a translation", slug);
  await api("/conversations", { email: `e2e-kai-${slug}@example.com`, body: german });

  await owner.goto(`/app/${slug}/inbox/1`);
  const messages = owner.getByRole("list", { name: "Messages" });
  await expect(messages).toContainText(german);
  await expect(messages).toContainText("Couldn't translate it");
  await checkpoint(owner, "translation-failed");
  await needsTranslation(slug);
  await nextModelReply(translated(english, "de"), slug);
  const retrying = trpcRequest(owner, "conversations.retryTranslation");
  await messages.getByRole("button", { name: "Try again" }).click();
  await retrying;
  await expect(messages).toContainText(english);
  await expect(messages).toContainText("Translated from Deutsch");
  await expect(messages.getByRole("button", { name: "Try again" })).toBeHidden();
});

test("in the widget, a German customer gets the team's reply in German, with what the team wrote under Show original", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const owner = await signUp(browser, APP_URL, "Olive Owner");
  await createProject(owner, "Acme", slug);
  const api = await apiFor(owner, slug);
  await api("/support", { inbox: true, translate: true }, "PATCH");

  // A reader signed in on the portal writes in German from the widget's Messages.
  const kai = await signUp(browser, portalUrl(slug), "Kai");
  const german = `Wo finde ich meine Rechnungen (${slug})?`;
  await needsTranslation(slug);
  await nextModelReply(translated(`Where do I find my invoices (${slug})?`, "de"), slug);
  // Before the page's script has run, New message waits for it (pressed then, it would do nothing).
  const noScript = await browser.newContext({ javaScriptEnabled: false, storageState: await kai.context().storageState() });
  const bare = await noScript.newPage();
  await bare.goto(`${portalUrl(slug)}/widget?tab=messages`);
  await expect(bare.getByRole("button", { name: "New message" })).toBeDisabled();
  await noScript.close();
  await kai.goto(`${portalUrl(slug)}/widget?tab=messages`);
  await kai.getByRole("button", { name: "New message" }).click();
  await kai.getByRole("textbox", { name: "Message" }).fill(german);
  await kai.getByRole("button", { name: "Send" }).click();
  const thread = kai.getByRole("list", { name: "Messages" });
  await expect(thread).toContainText(german);

  // The team replies in English, sent in German.
  const reply = `In Billing → Invoices (${slug}).`;
  const inGerman = `Unter Abrechnung → Rechnungen (${slug}).`;
  await nextModelReply(translated(inGerman), reply);
  await owner.goto(`/app/${slug}/inbox/1`);
  await owner.getByRole("textbox", { name: "Reply" }).fill(reply);
  await expect(owner.locator(".inbox-reply-translation")).toContainText(inGerman);
  await owner.getByRole("button", { name: "Send", exact: true }).click();
  await expect(owner.getByRole("list", { name: "Messages" })).toContainText("Sent in Deutsch");

  // The customer reads the German; what the team wrote is a click away.
  await expect(thread).toContainText(inGerman);
  const original = thread.getByText(reply, { exact: true });
  await expect(original).toBeHidden();
  // A short window, so opening it needs scrolling past the sticky reply box.
  await kai.setViewportSize({ width: 390, height: 520 });
  await thread.getByText("Show original").click();
  await expect(original).toBeVisible();
  // Scrolled into view as it opens, clear of the reply box below it.
  await expect(original).toBeInViewport({ ratio: 1 });
  const shown = (await original.boundingBox())!;
  const replyBox = (await kai.getByRole("textbox", { name: "Reply" }).boundingBox())!;
  expect(shown.y + shown.height).toBeLessThanOrEqual(replyBox.y);
  await kai.setViewportSize({ width: 1280, height: 800 });
  await expect(thread.getByText("Hide original")).toBeVisible();
  // Each read in its own language's voice: the German reply marked German, what the team wrote marked English.
  await expect(thread.getByText(inGerman, { exact: true })).toHaveAttribute("lang", "de");
  await expect(original).toHaveAttribute("lang", "en");
  await checkpoint(kai, "widget-show-original");
  await kai.setViewportSize({ width: 390, height: 844 });
  await checkpoint(kai, "widget-show-original-phone");
});
