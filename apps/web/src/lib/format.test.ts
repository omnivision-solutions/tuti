import { MESSAGES } from "@tuti/shared/messages";
import { createTranslator } from "next-intl";
import { expect, test } from "vitest";

import { asking, askingTotal, backAtParts, conversationDay, emailVotersLabel, etaOnPortal, etaToast, firstLine, formatDate, formatDay, formatMonth, formatShortDate, goesOutIn, heldCommentName, shortDate, initial, longDuration, replyTime, replyTimeUnit, replyWhere, rowBy, rowLine, sharedWord, shortDuration, shortReplyTime, subjectFrom, timeAgo, waitedFor } from "./format";

test.each([
  ["2026-11-10T00:01:00Z", "2026-11-10T23:59:00Z", "Today · 10 November"],
  ["2026-11-09T23:59:00Z", "2026-11-10T00:01:00Z", "Yesterday · 9 November"],
  ["2025-12-31T18:00:00Z", "2026-01-01T02:00:00Z", "Yesterday · 31 December"],
  ["2026-11-08T12:00:00Z", "2026-11-10T12:00:00Z", "8 November"],
  ["2026-11-11T12:00:00Z", "2026-11-10T12:00:00Z", "11 November"],
  ["2025-11-12T12:00:00Z", "2026-11-10T12:00:00Z", "12 November 2025"],
])("conversation day %s, relative to %s", (date, now, label) => {
  expect(conversationDay(new Date(date), "UTC", new Date(now))).toBe(label);
});

test.each([
  ["2026-03-08T07:30:00Z", "2026-03-09T19:00:00Z", "America/Los_Angeles", "7 March"],
  ["2026-03-08T08:30:00Z", "2026-03-09T19:00:00Z", "America/Los_Angeles", "Yesterday · 8 March"],
  ["2026-11-10T23:30:00Z", "2026-11-11T01:00:00Z", "America/Los_Angeles", "Today · 10 November"],
  ["2026-11-10T23:30:00Z", "2026-11-11T01:00:00Z", "Asia/Tokyo", "Today · 11 November"],
])("conversation days use calendar boundaries in %s / %s / %s", (date, now, zone, label) => {
  expect(conversationDay(new Date(date), zone, new Date(now))).toBe(label);
});

const now = new Date("2026-10-18T12:00:00Z");
const ago = (seconds: number) => timeAgo(new Date(now.getTime() - seconds * 1000), now);

test.each([
  [10, "just now"],
  [60, "1 minute ago"],
  [2 * 3600, "2 hours ago"],
  [24 * 3600, "yesterday"],
  [3 * 24 * 3600, "3 days ago"],
  [14 * 24 * 3600, "2 weeks ago"],
  [400 * 24 * 3600, "last year"],
])("%i seconds → %j", (seconds, text) => {
  expect(ago(seconds)).toBe(text);
});

test.each([
  [30, "1m"],
  [45 * 60, "45m"],
  [3 * 3600 + 59 * 60, "3h"],
  [49 * 3600, "2d"],
])("shortDuration: %i seconds → %j", (seconds, text) => {
  expect(shortDuration(new Date(now.getTime() - seconds * 1000), now)).toBe(text);
});

test.each([
  [10, "1 minute"],
  [5 * 60, "5 minutes"],
  [3600, "1 hour"],
  [2 * 24 * 3600, "2 days"],
])("longDuration: %i seconds → %j", (seconds, text) => {
  expect(longDuration(new Date(now.getTime() - seconds * 1000), now)).toBe(text);
});

test("Who's asking: totals with up to two decimals, small ones with their digits", () => {
  expect(asking(1500.5, "mrr")).toBe("1,500.5 MRR");
  expect(asking(12400, "mrr")).toBe("12,400 MRR");
  expect(asking(0.004, "mrr")).toBe("0.004 MRR");
  expect(asking(0.12345, "seats")).toBe("0.123 Seats");
  // In the team's name and format for it.
  expect(asking(12400, "mrr", { mrr: { label: "MRR", format: "money" } })).toBe("$12,400 MRR");
  expect(asking(12400.5, "seats", { seats: { format: "number" } })).toBe("12,400.5 Seats");
  // The number on its own, for a column headed with the property (Companies): a small one kept too.
  expect(askingTotal(0.004, "mrr")).toBe("0.004");
  expect(askingTotal(12400, "mrr", { mrr: { format: "money" } })).toBe("$12,400");
});

test("a message's first line with something on it, cut short past 140 characters, never through an emoji; a name's initial whole", () => {
  expect(firstLine("\n  \nHello there\nsecond")).toBe("Hello there");
  expect(firstLine("  ")).toBeUndefined();
  const long = "🦜".repeat(150);
  expect(firstLine(long)).toBe(`${"🦜".repeat(139)}…`);
  expect(firstLine("x".repeat(140))).toBe("x".repeat(140));
  // An accent typed as its own mark goes with its letter: past the cut or fitting, by letters.
  expect(firstLine(`${"x".repeat(138)}e\u0301yz`)).toBe(`${"x".repeat(138)}e\u0301…`);
  expect(firstLine("e\u0301".repeat(140))).toBe("e\u0301".repeat(140));
  expect(initial("🦜 Polly")).toBe("🦜");
  expect(initial(" ")).toBe("?");
  // Flags and joined emoji are one character each, as seen.
  expect(firstLine("🇳🇿".repeat(150))).toBe(`${"🇳🇿".repeat(139)}…`);
  expect(initial("👩🏽‍💻 Ada")).toBe("👩🏽‍💻");
  expect(initial("sam")).toBe("S");
});

test("an Inbox row's line beside its subject: not when the subject is it, or was made from it; shown when a subject someone wrote only starts like it", () => {
  const long = `https://example.com/reports/export?id=${"8f3c2a91".repeat(10)}`;
  // Made from it (cut at 80): not said twice.
  expect(rowLine(subjectFrom(long), long)).toBeUndefined();
  expect(rowLine("Help", "Help")).toBeUndefined();
  // A long subject that is the message itself (an AI question passed to the team): not said twice, cut or not.
  const question = `How do I ${"export a very long report ".repeat(9)}?`;
  expect(rowLine(question, `${question}\n\nThey'd like it by Friday`)).toBeUndefined();
  // A subject someone wrote, ending in "…", and a message going on from it: shown.
  expect(rowLine("Billing…", "Billing page shows the wrong total")).toBe("Billing page shows the wrong total");
  expect(rowLine("Can't export", "The button does nothing\nOn reports")).toBe("The button does nothing");
});

test("an Inbox row says who wrote its latest message when it isn't the person: the AI, you, or a teammate by first name", () => {
  expect(rowBy({ author: "USER", authorId: "u1", name: "Sam Lee" }, "me")).toBeUndefined();
  // A colleague they Cc'd replied: not them, so the row says who.
  expect(rowBy({ author: "USER", authorId: null, name: null, fromAddress: "e2e-bob@example.com" }, "me")).toBe("e2e-bob@example.com");
  // An "Ask a person" conversation ends with the AI's answer, not the person's question.
  expect(rowBy({ author: "AI", authorId: null, name: null }, "me")).toBe("AI");
  expect(rowBy({ author: "TEAM", authorId: "me", name: "Olive Owner" }, "me")).toBe("You");
  expect(rowBy({ author: "TEAM", authorId: "t2", name: "Tess Team" }, "me")).toBe("Tess");
  expect(rowBy({ author: "TEAM", authorId: null, name: null }, "me")).toBe("Tuti");
});

test.each([
  [3, "a few minutes", "< 5 min"],
  [20, "under an hour", "< 1 h"],
  [60, "an hour", "1 h"],
  [61, "2 hours", "2 h"],
  [23 * 60, "23 hours", "23 h"],
  [24 * 60, "a day", "1 d"],
  [50 * 60, "3 days", "3 d"],
])("a usual reply in %i minutes → %j, short %j", (minutes, text, short) => {
  expect(replyTime(minutes * 60_000)).toBe(text);
  expect(shortReplyTime(minutes * 60_000)).toBe(short);
});

test("the widget's reply time, as its message's values, in the same steps; the message words each in English and German", () => {
  const usually = (language: "en" | "de", minutes: number) =>
    createTranslator({ locale: language, messages: MESSAGES[language], namespace: "widget" })("usuallyReplies", replyTimeUnit(minutes * 60_000));
  const steps: [number, string, string][] = [
    [3, "Usually replies in a few minutes", "Antwortet meist in wenigen Minuten"],
    [20, "Usually replies in under an hour", "Antwortet meist in unter einer Stunde"],
    [60, "Usually replies in an hour", "Antwortet meist in einer Stunde"],
    [61, "Usually replies in 2 hours", "Antwortet meist in 2 Stunden"],
    [24 * 60, "Usually replies in a day", "Antwortet meist in einem Tag"],
    [50 * 60, "Usually replies in 3 days", "Antwortet meist in 3 Tagen"],
  ];
  for (const [minutes, english, german] of steps) {
    // The English matches replyTime's (the inbox's) for the same time.
    expect(usually("en", minutes), `${minutes}`).toBe(`Usually replies in ${replyTime(minutes * 60_000)}`);
    expect(usually("en", minutes)).toBe(english);
    expect(usually("de", minutes)).toBe(german);
  }
});

test("a post's ETA is on the portal from this month on, until it's completed or closed; setting one says so only then", () => {
  const now = new Date(Date.UTC(2026, 10, 15, 12));
  expect(etaOnPortal(new Date(Date.UTC(2026, 10)), "PLANNED", now)).toBe(true);
  expect(etaOnPortal(new Date(Date.UTC(2026, 9)), "PLANNED", now)).toBe(false);
  expect(etaOnPortal(new Date(Date.UTC(2027, 2)), "COMPLETED", now)).toBe(false);
  expect(etaOnPortal(new Date(Date.UTC(2027, 2)), "CLOSED", now)).toBe(false);
  expect(etaToast("2027-03", "IN_PROGRESS", now)).toBe("ETA: March 2027, shown on the portal");
  expect(etaToast("2027-03", "CLOSED", now)).toBe("ETA: March 2027");
  expect(etaToast("2027-03", "COMPLETED", now)).toBe("ETA: March 2027");
  expect(etaToast("2026-10", "PLANNED", now)).toBe("ETA: October 2026");
});

test("Email voters says who it reaches, and that the project's email is paused rather than that nobody voted", () => {
  expect(emailVotersLabel(40)).toBe("Email 40 voters");
  expect(emailVotersLabel(1)).toBe("Email 1 voter");
  expect(emailVotersLabel(0)).toBe("Email voters (nobody to email)");
  expect(emailVotersLabel("paused")).toBe("Email voters (your project's email is paused)");
});

test("a short date has its year only when it isn't this one's", () => {
  const now = new Date("2026-11-19T12:00:00Z");
  expect(formatShortDate(new Date("2026-12-18T15:00:00Z"), now)).toBe("18 Dec");
  expect(formatShortDate(new Date("2027-01-05T00:30:00Z"), now)).toBe("5 Jan 2027");
});

test("a portal page's days, months and times ago are in its language; English keeps day, month, year", () => {
  const day = new Date("2026-11-19T12:00:00Z");
  expect([formatDate(day), formatDay(day), formatMonth(day)]).toEqual(["19 November 2026", "19 Nov", "November 2026"]);
  expect([formatDate(day, "de"), formatDay(day, "de"), formatMonth(day, "de")]).toEqual(["19. November 2026", "19. Nov.", "November 2026"]);
  expect(formatDate(day, "ja")).toBe("2026年11月19日");
  const now = new Date("2026-11-22T12:00:00Z");
  expect([timeAgo(day, now), timeAgo(day, now, "de"), timeAgo(now, now, "de"), timeAgo(now, now)]).toEqual(["3 days ago", "vor 3 Tagen", "jetzt", "just now"]);
  // Narrow, for a tight row: every step a number.
  const weeks = new Date(now.getTime() - 21 * 86_400_000);
  const yesterday = new Date(now.getTime() - 86_400_000);
  expect([timeAgo(weeks, now, "en", "narrow"), timeAgo(yesterday, now, "en", "narrow"), timeAgo(now, now, "en", "narrow")]).toEqual(["3w ago", "1d ago", "just now"]);
  expect(timeAgo(new Date(now.getTime() - 20_000), now, "de", "narrow")).toBe("jetzt");
});

test("the changelog timeline's dates: English months in three letters (Sep, not en-GB's Sept), another language's own short month", () => {
  const september = new Date("2026-09-07T12:00:00Z");
  expect(shortDate(september, "en")).toBe("7 Sep 2026");
  expect(shortDate(new Date("2026-11-19T00:00:00Z"), "en")).toBe("19 Nov 2026");
  expect(shortDate(september, "de")).toBe("7. Sept. 2026");
  expect(shortDate(september, "fr")).toBe("7 sept. 2026");
});

test("an away team's return in the widget's words, by the reader's own calendar and clock: today, tomorrow, a weekday within 6 days, else a date", () => {
  // Thursday 3 December 2026, 22:00 UTC: 17:00 Thursday in New York, 07:00 Friday in Tokyo.
  const now = new Date("2026-12-03T22:00:00Z");
  const back = (language: keyof typeof MESSAGES, at: string, zone: string) =>
    createTranslator({ locale: language, messages: MESSAGES[language], namespace: "widget" })("backAt", backAtParts(new Date(at), now, language, zone));
  // A team in Berlin opening at 9:00 Friday (08:00 UTC): tomorrow in New York, at its own hour; still today in Tokyo.
  expect(back("en", "2026-12-04T08:00:00Z", "America/New_York")).toBe("Back tomorrow at 3:00 AM");
  expect(back("ja", "2026-12-04T08:00:00Z", "Asia/Tokyo")).toBe("17:00に戻ります");
  expect(back("de", "2026-12-04T08:00:00Z", "Europe/Berlin")).toBe("Zurück morgen um 9:00");
  expect(back("en", "2026-12-03T23:30:00Z", "America/New_York")).toBe("Back at 6:30 PM");
  expect(back("fr", "2026-12-07T08:00:00Z", "Europe/Paris")).toBe("De retour lundi à 9:00");
  expect(back("en", "2026-12-09T08:00:00Z", "America/New_York")).toBe("Back Wednesday at 3:00 AM");
  // 7 days on, a weekday name would read as this week's: a date.
  expect(back("en", "2026-12-10T08:00:00Z", "America/New_York")).toBe("Back Dec 10 at 3:00 AM");
  expect(back("de", "2026-12-14T08:00:00Z", "Europe/Berlin")).toBe("Zurück am 14. Dez. um 9:00");
});

test("a conversation waiting on the team says when they're back while they're away, else when they usually reply", () => {
  const t = createTranslator({ locale: "en", messages: MESSAGES.en, namespace: "widget" });
  const now = new Date("2026-12-03T22:00:00Z");
  const back = new Date("2026-12-04T14:00:00Z");
  // In the zone the tests run in, as the browser's would be (backAtParts' own test covers the words by zone).
  const away = t("backAt", backAtParts(back, now, "en"));
  expect(away).toMatch(/^Back /);
  expect(replyWhere("e2e-v@example.com", 180_000, back, now, "en", t)).toBe(`${away} · We'll email you if you've left`);
  expect(replyWhere(null, null, back, now, "en", t)).toBe(away);
  // Back has passed: when they usually reply, as Home says it.
  expect(replyWhere("e2e-v@example.com", 180_000, now, now, "en", t)).toBe("Usually replies in a few minutes · We'll email you if you've left");
  expect(replyWhere(null, 2 * 86_400_000, null, now, "en", t)).toBe("Usually replies in 2 days");
  // Neither known.
  expect(replyWhere("e2e-v@example.com", null, null, now, "en", t)).toBe("We'll reply here, or by email if you've left");
  expect(replyWhere(null, null, null, now, "en", t)).toBe("We'll reply here");
});

test("a held comment is named by its first words, or as an image's when it has none", () => {
  expect(heldCommentName("Me too\nand more")).toBe("comment “Me too”");
  expect(heldCommentName("")).toBe("comment with an image");
});

test("Home's rail: how long one has waited, a week or a month ago in numbers, not words; when an update goes out, rounded to the hour from 55 minutes", () => {
  const now = new Date("2026-12-24T12:00:00Z");
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
  expect([0, 12, 60, 24 * 60, 8 * 24 * 60, 21 * 24 * 60, 40 * 24 * 60].map((minutes) => waitedFor(ago(minutes), now))).toEqual(["1 min", "12 min", "1 hour", "1 day", "1 week", "3 weeks", "1 month"]);
  expect([0, 40, 54, 56, 170, 26 * 60, 3 * 24 * 60].map((minutes) => goesOutIn(ago(-minutes), now))).toEqual(["Now", "In 40 min", "In 54 min", "In 1 hour", "In 3 hours", "Tomorrow", "In 3 days"]);
});

test.each([
  // As the newest title writes it, a trailing "s" and case ignored.
  [["Exports time out", "CSV export is empty", "EXPORT button does nothing"], "Exports"],
  // Not a common word, even one every title has: the word that says what they're about.
  [["Please fix login", "Login broken please", "Please, login is broken"], "login"],
  // Fewer than 4 letters: none.
  [["App crash on start", "The app crashed", "My app froze"], null],
  [["Dark mode", "Exports"], null],
])("the word %j share: %s", (titles, word) => {
  expect(sharedWord(titles)).toBe(word);
});
