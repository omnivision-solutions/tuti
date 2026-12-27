import { dateLocale } from "@tuti/shared/dates";
import type { useTranslations } from "next-intl";

import { formatOf, formatProperty, propertyLabel, type PropertyFormats } from "./property-formats";

type WidgetT = ReturnType<typeof useTranslations<"widget">>;


const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 60 * 60],
  ["month", 30 * 24 * 60 * 60],
  ["week", 7 * 24 * 60 * 60],
  ["day", 24 * 60 * 60],
  ["hour", 60 * 60],
  ["minute", 60],
];

/**
 * "3 days ago", "yesterday", "just now", in `language` (a portal's: "vor 3 Tagen", "jetzt"); `narrow` for a tight row,
 * every step a number: "3w ago", "1mo ago", "1d ago".
 */
export function timeAgo(date: Date, now = new Date(), language = "en", style: "long" | "narrow" = "long"): string {
  const relative = new Intl.RelativeTimeFormat(language, style === "narrow" ? { numeric: "always", style } : { numeric: "auto" });
  const seconds = Math.round((date.getTime() - now.getTime()) / 1000);
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) {
      return relative.format(Math.round(seconds / size), unit);
    }
  }
  // Under a minute, "now" in the page's language ("jetzt"), never narrow's "in 0 Sek.".
  return language === "en" ? "just now" : new Intl.RelativeTimeFormat(language, { numeric: "auto", style }).format(0, "second");
}

/** How long something has waited, Home's Reply lane's: "3 weeks", "1 week" (never "last week"), "2 hours", "12 min". */
export const waitedFor = (date: Date, now = new Date()) =>
  timeAgo(date, now)
    .replace(/ ago$/, "")
    .replace(/^(last|next) /, "1 ")
    .replace("yesterday", "1 day")
    .replace("just now", "1 min")
    .replace(/ minutes?$/, " min");

/** When something goes out, Home's rail's label: "Now", "In 40 min", "In 3 hours" (rounded), "Tomorrow", "In 3 days". */
export function goesOutIn(date: Date, now = new Date()): string {
  const minutes = Math.round((date.getTime() - now.getTime()) / 60_000);
  if (minutes < 1) return "Now";
  if (minutes < 55) return `In ${minutes} min`;
  if (minutes < 24 * 60) return Math.round(minutes / 60) === 1 ? "In 1 hour" : `In ${Math.round(minutes / 60)} hours`;
  return timeAgo(date, now).replace(/^./, (c) => c.toUpperCase());
}

/** A day, like "19 October 2026" (UTC, so server and browser agree); shared with the emails. */
export { dateLocale, formatDate } from "@tuti/shared/dates";

/** A day in a tight row, like "18 Dec" (UTC, as formatDate), with its year when it isn't this one's: "18 Nov 2027". */
export function formatShortDate(date: Date, now = new Date()): string {
  const year = date.getUTCFullYear() === now.getUTCFullYear() ? undefined : "numeric";
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year, timeZone: "UTC" });
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * "7 Nov 2026": the timeline's margin (in English every month three letters, as "Sep", not en-GB's "Sept"); in another
 * language, its own short month ("7. Nov. 2026").
 */
export const shortDate = (date: Date, language: string) =>
  language === "en"
    ? `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`
    : date.toLocaleDateString(dateLocale(language), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** A day, short, like "6 Oct" (UTC, as formatDate). */
export function formatDay(date: Date, language = "en"): string {
  return date.toLocaleDateString(dateLocale(language), { day: "numeric", month: "short", timeZone: "UTC" });
}

/** A calendar day in the viewer's explicit time zone, independent of the server's zone and DST. */
export function conversationDayKey(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(date);
  const value = (type: string) => Number(parts.find((part) => part.type === type)!.value);
  return Date.UTC(value("year"), value("month") - 1, value("day"));
}

/** Inbox day divider, relative to the viewer's calendar day. */
export function conversationDay(date: Date, timeZone: string, now = new Date()): string {
  const days = (conversationDayKey(now, timeZone) - conversationDayKey(date, timeZone)) / 86_400_000;
  const relative = days === 0 ? "Today · " : days === 1 ? "Yesterday · " : "";
  const year = (d: Date) => d.toLocaleDateString("en-GB", { year: "numeric", timeZone });
  return relative + date.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone, ...(relative || year(date) === year(now) ? {} : { year: "numeric" }) });
}

/** A month, like "November 2026" (UTC, as formatDate): a post's ETA. */
export function formatMonth(date: Date, language = "en"): string {
  return date.toLocaleDateString(dateLocale(language), { month: "long", year: "numeric", timeZone: "UTC" });
}

/**
 * Whether the portal's post shows its ETA: not once it's shipped or closed, nor once that month has passed (a missed
 * date isn't a promise).
 */
export function etaOnPortal(eta: Date, status: string, now = new Date()): boolean {
  return status !== "COMPLETED" && status !== "CLOSED" && eta >= new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth()));
}

/** What setting an ETA (`month`, "2027-03") says in the app: that readers see it on the portal's post, only when they will. */
export function etaToast(month: string, status: string, now = new Date()): string {
  const eta = new Date(`${month}-01T00:00:00Z`);
  return `ETA: ${formatMonth(eta)}${etaOnPortal(eta, status, now) ? ", shown on the portal" : ""}`;
}

/** How long since `date`, in whole minutes, hours or days (under a minute is 1 minute). */
function duration(date: Date, now: Date): [number, "minute" | "hour" | "day"] {
  const minutes = Math.max(1, Math.floor((now.getTime() - date.getTime()) / 60_000));
  const hours = Math.floor(minutes / 60);
  return minutes < 60 ? [minutes, "minute"] : hours < 24 ? [hours, "hour"] : [Math.floor(hours / 24), "day"];
}

/** How long since `date`, short: "5m", "3h", "2d" (under a minute is "1m"). */
export function shortDuration(date: Date, now = new Date()): string {
  const [n, unit] = duration(date, now);
  return `${n}${unit[0]}`;
}

/** `shortDuration` in words, to be read out: "5 minutes", "1 hour", "2 days". */
export function longDuration(date: Date, now = new Date()): string {
  const [n, unit] = duration(date, now);
  return new Intl.NumberFormat("en", { style: "unit", unit, unitDisplay: "long" }).format(n);
}

/** A usual reply time, rounded up as promises are: "a few minutes", "under an hour", "an hour", "2 hours", "a day", "3 days". */
export function replyTime(ms: number): string {
  const minutes = ms / 60_000;
  if (minutes <= 5) {
    return "a few minutes";
  }
  if (minutes < 60) {
    return "under an hour";
  }
  const hours = Math.ceil(minutes / 60);
  if (hours < 24) {
    return hours === 1 ? "an hour" : `${hours} hours`;
  }
  const days = Math.ceil(hours / 24);
  return days === 1 ? "a day" : `${days} days`;
}

/**
 * Who's asking: a post's voters' total of a number property ("12,400 Seats"), in the team's name and format for it
 * ("$12,400 MRR"; else its key in words); without a number format, a small one keeps its digits ("0.004 MRR").
 */
export function asking(total: number, property: string, formats: PropertyFormats = {}): string {
  return `${askingTotal(total, property, formats)} ${propertyLabel(formats, property)}`;
}

/** Who's asking's number on its own ("$12,400", "0.004"), as asking() shows it: for a column headed with the property. */
export function askingTotal(total: number, property: string, formats: PropertyFormats = {}): string {
  const format = formatOf(formats, property)?.format;
  const digits = Math.abs(total) < 1 ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 2 };
  return format === "number" || format === "money" ? formatProperty(formats, property, total) : total.toLocaleString("en-US", digits);
}

let splitter: Intl.Segmenter | undefined;
/**
 * Text as people see its characters: a flag, an emoji with a skin tone or a joined family is one. Split as they're asked
 * for, by one splitter kept (making one costs more than a short line's splitting), made at first use: older browsers have none.
 */
const graphemes = (text: string) => (splitter ??= new Intl.Segmenter("en", { granularity: "grapheme" })).segment(text);

/** A message's first line with something on it, cut short past `max` characters (as seen: an emoji stays whole). */
export function firstLine(text: string, max = 140): string | undefined {
  const line = text.split("\n").find((part) => part.trim())?.trim();
  // No more characters than code units: it fits.
  if (line === undefined || line.length <= max) {
    return line;
  }
  let count = 0;
  let cut = 0;
  for (const { index } of graphemes(line)) {
    if (count === max - 1) {
      cut = index;
    } else if (count === max) {
      return `${line.slice(0, cut)}…`;
    }
    count++;
  }
  return line;
}

/** A held comment's Approve and Reject name it by its words (two on one post apart), or as an image's. */
export const heldCommentName = (body: string) => {
  const words = firstLine(body, 40);
  return words ? `comment “${words}”` : "comment with an image";
};

/** A name's first character, as an avatar shows it (a whole emoji, not part of one). */
export const initial = (name: string) => (graphemes(name.trim()).containing(0)?.segment ?? "?").toUpperCase();

/** A subject from the first line of the first message, when none is given. */
export const subjectFrom = (text: string) => {
  const line = text.split("\n", 1)[0]!.trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
};

/**
 * What an Inbox row shows of a conversation's latest message beside its subject: its first line (firstLine), unless it
 * says the same as the subject (cut the same way, for a long one: "Ask a person" makes the question both), or the
 * subject was made from it (subjectFrom, a conversation started without one).
 */
export function rowLine(subject: string, body: string): string | undefined {
  const line = firstLine(body);
  return line !== undefined && line !== firstLine(subject) && subjectFrom(body) !== subject ? line : undefined;
}

/**
 * Who wrote the latest message an Inbox row shows, said before it when it isn't the person: "AI", "You" (the team
 * member looking), another team member's first name, or "Tuti" (as the conversation says, when nobody's named: Tuti's own).
 */
export function rowBy(
  message: { author: "USER" | "TEAM" | "AI" | "TUTI"; authorId: string | null; name: string | null; fromAddress?: string | null },
  me: string,
): string | undefined {
  if (message.author === "AI") {
    return "AI";
  }
  // Someone else on the email thread (a Cc'd colleague): their address, as the conversation shows it.
  if (message.author === "USER") {
    return message.fromAddress ?? undefined;
  }
  return message.authorId === me ? "You" : message.name?.trim().split(/\s+/)[0] || "Tuti";
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The reply's Email voters switch, saying who it reaches ("Email 41 voters"), or why it reaches nobody. */
export const emailVotersLabel = (voters: number | "paused") =>
  voters === "paused" ? "Email voters (your project's email is paused)" : voters === 0 ? "Email voters (nobody to email)" : `Email ${plural(voters, "voter")}`;

/** replyTime's steps, short enough for a number's place (the Inbox overview's First reply): "< 5 min", "< 1 h", "2 h", "3 d". */
export function shortReplyTime(ms: number): string {
  const { unit, count } = replyTimeUnit(ms);
  return unit === "minutes" ? "< 5 min" : unit === "underHour" ? "< 1 h" : `${count} ${unit === "hours" ? "h" : "d"}`;
}

/**
 * When an away team is back (`widget.backAt`'s values), in the reader's language and zone (the browser's unless given):
 * "today" or "tomorrow" by the reader's calendar, else the weekday within 6 days, else a short date; the time in the
 * language's own clock ("9:00 AM", "9:00").
 */
export function backAtParts(back: Date, now: Date, language: string, timeZone?: string): { when: "today" | "tomorrow" | "weekday" | "date"; day: string; time: string } {
  const date = (at: Date) => Date.parse(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at));
  const days = Math.round((date(back) - date(now)) / 86_400_000);
  const day = new Intl.DateTimeFormat(language, { timeZone, ...(days > 6 ? { day: "numeric", month: "short" } : { weekday: "long" }) }).format(back);
  const time = new Intl.DateTimeFormat(language, { timeZone, hour: "numeric", minute: "2-digit" }).format(back);
  return { when: days <= 0 ? "today" : days === 1 ? "tomorrow" : days > 6 ? "date" : "weekday", day, time };
}

/**
 * Under a message waiting for the team, one short line: when they usually reply ("Usually replies in 2 days", Home's
 * words) or, away (office hours, `back` still to come), when they're back in the reader's zone; with an email to reach
 * them at, "We'll email you if you've left" after it (a reply they see here isn't emailed). Knowing neither, "We'll reply here" (or by email).
 */
export function replyWhere(email: string | null, ms: number | null, back: Date | null, now: Date, language: string, t: WidgetT): string {
  const when =
    back !== null && back > now ? t("backAt", backAtParts(back, now, language)) : ms === null ? null : t("usuallyReplies", replyTimeUnit(ms));
  if (when === null) return t(email ? "replyHereOrEmail" : "replyHere");
  return email ? `${when} · ${t("emailIfLeft")}` : when;
}

/** replyTime's steps as message values (`widget.usuallyReplies`), for the widget's words in its reader's language. */
export function replyTimeUnit(ms: number): { unit: "minutes" | "underHour" | "hours" | "days"; count: number } {
  const minutes = ms / 60_000;
  if (minutes <= 5) {
    return { unit: "minutes", count: 0 };
  }
  if (minutes < 60) {
    return { unit: "underHour", count: 0 };
  }
  const hours = Math.ceil(minutes / 60);
  return hours < 24 ? { unit: "hours", count: hours } : { unit: "days", count: Math.ceil(hours / 24) };
}

/** Words too common to say what reports are about ("about working"); compared lowercased, a trailing "s" too. */
const COMMON = new Set(
  "about after again also always anymore been before being cannot could does doesn didn error from have into just like make more need only other please problem should some still than that their them then there these they this what when where which while will with without work working would your issue".split(" "),
);
const stem = (word: string) => word.toLowerCase().replace(/s$/, "");

/**
 * The word every title shares (compared lowercased, a trailing "s" ignored; at least 4 letters, not a common one), as
 * written in the first (the newest), or null.
 */
export function sharedWord(titles: string[]) {
  const words = (title: string) => title.match(/\p{L}+/gu) ?? [];
  const [newest = "", ...rest] = titles;
  const others = rest.map((title) => new Set(words(title).map(stem)));
  return words(newest).find((word) => stem(word).length >= 4 && !COMMON.has(word.toLowerCase()) && !COMMON.has(stem(word)) && others.every((set) => set.has(stem(word)))) ?? null;
}
