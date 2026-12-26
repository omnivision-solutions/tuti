import { MESSAGES } from "@tuti/shared/messages";

import { BASE_PATTERN } from "./portal-base";
import { MAX_QUESTION } from "./widget-docs";
import { SLUG_PATTERN } from "./project-slugs";
import { WIDGET_ICONS } from "./widget-icons";
import {
  WIDGET_ASK_MESSAGE,
  WIDGET_ASK_READY_MESSAGE,
  WIDGET_CLOSABLE_MESSAGE,
  WIDGET_CLOSE_MESSAGE,
  WIDGET_IDENTIFY_MESSAGE,
  WIDGET_INLINE_NAME,
  WIDGET_PANEL_NAME,
  WIDGET_READY_MESSAGE,
  WIDGET_RESIZED_MESSAGE,
  WIDGET_SEEN_BEFORE_MESSAGE,
  WIDGET_SEEN_MESSAGE,
  WIDGET_SHOWN_MESSAGE,
  WIDGET_THEME_ASK_MESSAGE,
  WIDGET_THEME_MESSAGE,
  WIDGET_UNSEEN_MESSAGES,
  WIDGET_WIDE_MESSAGE,
} from "./widget-messages";

/**
 * The widget loader served at /api/widget.js, for customers' own sites:
 *
 *   <script src="https://tuti.so/api/widget.js" data-project="acme" async></script>
 *
 * Adds a launcher, a round button with an icon, that opens the project's portal /widget
 * page in an iframe. Plain ES5 without dependencies, and it never puts data into HTML: the
 * slug is checked against SLUG_PATTERN before it becomes part of a URL, and icons are built
 * as SVG elements (an uploaded one is an image's src). The SDK is documented in docs/widget.md.
 *
 * The launcher's name (its aria-label and tooltip), colour, corner and icon come from
 * /api/widget/latest (set in the app), along with the latest announcement; the button appears once that's read (or
 * after 3 seconds without it), so it doesn't change under the visitor's pointer. A browser that has shown it here before
 * draws it at once as it last looked (`tuti:look:<project>`, kept in the customer site's localStorage) and puts right what
 * has changed since once the answer's in; the dot and the popup always wait for the answer.
 * `data-hide-launcher` (or `TutiSettings.hideLauncher`) leaves it out, for sites with
 * their own button.
 *
 * `data-on-portal` is the portal's own tag (Customize → Widget): the panel is the page's own
 * origin's `/widget` (a custom domain's too, where the reader's session is), under the path its value
 * names for a portal under a path of the team's site (`data-on-portal="/support"`: /support/widget), and the page
 * isn't one of the team's sites for Home's "Get set up".
 *
 * `data-theme` (or `TutiSettings.theme`) picks light or dark for every panel and the button, unless it has the team's own colour ("auto", the default,
 * is the project's colour scheme, from Customize → Branding: by default the visitor's setting); the panels' frames
 * carry it in their names (WIDGET_FRAME_NAME). `Tuti.setTheme(theme)` changes it, panels already open too.
 *
 * `data-display` (or `TutiSettings.display`) picks how it shows: "launcher" (the default,
 * a panel above the button), "sidebar" (a full-height drawer on the button's side, over a
 * backdrop on narrow screens) or "inline" (no button). Any element with `data-tuti-inline`
 * gets the panel in it, in every mode: its own iframe, at the tab it names
 * (`data-tuti-inline="docs"`; empty for Home), without a close button; elements
 * added later get one too.
 *
 * Signing people in (their account in the customer's app, through the project's
 * JWT SSO): `Tuti.identify(getToken)` after the script loads, or
 * `window.TutiSettings = { identify: getToken }` before it. `getToken` returns a
 * fresh SSO token (or a promise of one); it's called whenever the panel is ready
 * for one, and the token is sent only to the portal's origin.
 *
 * `Tuti.open()` opens the panel, `Tuti.open({ tab })` at a tab,
 * `Tuti.open({ ask: "<question>" })` with the AI assistant answering it (over Home the first time; `ask: true`:
 * the assistant as it was; the portal's Ask AI), and `Tuti.open({ article: "<id or slug>" })` at a docs article, as does clicking any
 * element with `data-tuti-article="<id or slug>"` (contextual help buttons; one listener
 * on the document, so elements added later work too). `Tuti.close()` closes it.
 *
 * A dot on the button says there's an announced changelog entry this visitor hasn't
 * seen yet (what this browser has seen is kept in the customer site's localStorage);
 * `Tuti.unseen()` and `Tuti.on("unseen", callback)` tell the page, for its own button.
 * For people the page signs in it's per person, across devices: when this browser hasn't
 * seen the latest announcement, the script asks /api/widget/seen (with a fresh token from
 * `getToken`) whether they have elsewhere, and tells it when the panel has shown one. The
 * later of the two times counts. A panel asking (`ask`) hears that same time, from before
 * what it shows now (What's new marks what's unread, Home counts it). A private portal's latest announcement
 * comes from there too, for someone signed in who may read the portal; nobody else's dot lights for it. So does a
 * public portal's when a newer one is for some reader groups only (/api/widget/latest's `groups`): the newest the
 * person may read, theirs included; the popup's card for it comes from there too (it's everyone's latest otherwise).
 *
 * With the popup on (Settings → Changelog), a new announcement also shows as a small card above the launcher (its cover,
 * title, two lines and Read more), when it's unseen by the dot's rule and was published since this browser last loaded a
 * page with the widget (kept in localStorage; never on the first visit, so nobody's greeted by old news). Closing it
 * keeps it away for that entry in this browser (the dot stays till What's new is opened); a reload is a new visit, so
 * one left open doesn't come back either. With the launcher hidden (the page's own button), in the launcher's corner; not
 * on a portal whose team turned its launcher off. Not inline or as a sidebar, nor while the panel's open.
 * For someone the page signs in, the card is the newest announcement they may read (/api/widget/seen's): a private
 * portal's, or a newer one for their groups; another person signed in drops it till theirs is read. Not on the portal's
 * own pages, whose readers sign in by its cookie, which the script doesn't act with (no identify there).
 *
 * `own`: Tuti's own portal (lib/app-portal.ts), whose panel is its address on the app's domain (tuti.so/support/widget), where
 * the Tuti account's session is: at its portal host (support.tuti.so) nobody is ever signed in, as that host sends every page there.
 */
export function widgetLoader(portalTemplate: string, own: { slug: string; url: string } | null = null): string {
  // The script's own words (its Close buttons, the popup's, the launcher's "new updates") in every language the portal is
  // offered in, from the portal's messages: the panel's are its page's.
  const words = Object.fromEntries(
    Object.entries(MESSAGES).map(([code, { widget, changelog }]) => [
      code,
      {
        close: widget.close,
        whatsNew: widget.whatsNew,
        readMore: widget.readMore.replace(/<hidden>.*<\/hidden>/, ""),
        newUpdates: widget.newUpdates,
        // The popup's reactions, as the portal words them.
        reactWith: changelog.reactWith,
        reactWithCount: changelog.reactWithCount,
        signInToReact: changelog.signInToReact,
      },
    ]),
  );
  return `(function () {
  "use strict";
  var script = document.currentScript;
  // A Tuti portal's page has its own tag (data-on-portal), in the page as sent: another copy there (the team's Custom code)
  // gives way to it, whichever runs first, so the portal's Ask AI and sign-in work.
  if (window.__tutiWidget || (script && !script.hasAttribute("data-on-portal") && document.querySelector("script[data-on-portal]"))) return;
  window.__tutiWidget = true;
  var slug = script && script.getAttribute("data-project");
  if (!slug || !${SLUG_PATTERN}.test(slug)) {
    console.error("Tuti widget: set data-project to your project's URL name, e.g. data-project=\\"acme\\"");
    return;
  }
  var onPortal = script.hasAttribute("data-on-portal");
  // The portal's own tag is set in Customize, never by the page's TutiSettings (the team's Custom code, which runs after
  // hydration: its settings applying or not would depend on which loaded first).
  var settings = onPortal ? {} : window.TutiSettings || {};
  var display = script.getAttribute("data-display") || settings.display || "launcher";
  if (display !== "launcher" && display !== "sidebar" && display !== "inline") {
    console.error("Tuti widget: display is one of launcher, sidebar or inline");
    display = "launcher";
  }
  var sidebar = display === "sidebar";
  var hideLauncher = display === "inline" || script.hasAttribute("data-hide-launcher") || settings.hideLauncher === true;
  // On the portal, its value is the path the portal is under on the team's site (empty at its own address).
  var portalPath = onPortal ? script.getAttribute("data-on-portal") : "";
  if (!${BASE_PATTERN}.test(portalPath)) portalPath = "";
  var portal = onPortal
    ? window.location.origin + portalPath
    : ${own ? `slug === ${JSON.stringify(own.slug)} ? ${JSON.stringify(own.url)} : ` : ""}${JSON.stringify(portalTemplate)}.replace("{project}", slug).replace(/\\/$/, "");
  var origin = new URL(portal).origin;
  var api = new URL(script.src).origin;
  // The panel's and the popup's edge: a faint line in the mode's ink, and one lift in both modes.
  var LIFT = "0 18px 40px -16px rgba(40, 38, 36, 0.16), 0 4px 16px -8px rgba(40, 38, 36, 0.08)";
  function edge(dark) {
    return dark ? "rgba(255, 255, 255, 0.1)" : "rgba(0, 0, 0, 0.08)";
  }
  var seenKey = "tuti:seen:" + slug;
  // Light or dark: the site's pick, which its panels take too (in their frames' names), or auto: the project's
  // colour scheme (Customize → Branding, from /api/widget/latest), and with none the visitor's.
  function isTheme(value) {
    if (value === "auto" || value === "light" || value === "dark") return true;
    console.error("Tuti widget: theme is one of auto, light or dark");
    return false;
  }
  // The panel's language (docs/plan.md L20): \`data-locale\` (or \`TutiSettings.locale\`), a language tag (de, or de-AT: de), else
  // the identify token's \`locale\` (the person's, in the site's app), else the browser's languages; on the portal, its page's (its address's). Matched to the portal's own languages, its default
  // first, once /api/widget/latest says them (\`offered\`); till then the panel opens at the default language's address,
  // and moves to its language's once they're known (repoint).
  var WORDS = ${JSON.stringify(words)};
  var TAG = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{1,8})*$/;
  var locale = onPortal ? null : script.getAttribute("data-locale") || settings.locale || null;
  if (locale !== null && (typeof locale !== "string" || !TAG.test(locale))) {
    console.error("Tuti widget: locale is a language tag, e.g. \\"de\\" or \\"pt-BR\\"");
    locale = null;
  }
  var offered = null;
  // The token's, kept in this browser so the next page view's panels open in it (from the last token: one without a locale,
  // or nobody signed in, forgets it).
  var personKey = "tuti:locale:" + slug;
  var personLocale = onPortal || locale ? null : storage(function (s) { return s.getItem(personKey); });
  if (personLocale !== null && !TAG.test(personLocale)) personLocale = null;
  function wanted() {
    if (locale) return [locale];
    var browser = window.navigator || {};
    var languages = browser.languages && browser.languages.length ? browser.languages : browser.language ? [browser.language] : [];
    // The person's first, then the browser's (one the portal doesn't serve falls through to them). Only where the page signs
    // people in: its logged-out pages (no identify) aren't that person's.
    if (personLocale && (getToken || typeof settings.identify === "function")) return [personLocale].concat(Array.prototype.slice.call(languages));
    return languages;
  }
  // The first of \`tags\` one of \`codes\` matches: whole (pt-br), else by its first part (de-AT: de; pt: pt-BR).
  function pick(tags, codes) {
    var first = function (tag) { return String(tag).toLowerCase().split("-")[0]; };
    for (var i = 0; i < tags.length; i++) {
      for (var j = 0; j < codes.length; j++) if (codes[j].toLowerCase() === String(tags[i]).toLowerCase()) return codes[j];
      for (var k = 0; k < codes.length; k++) if (first(codes[k]) === first(tags[i])) return codes[k];
    }
    return null;
  }
  // On the portal, the language whose prefix the page's address has (the portal sends any it doesn't serve to the default's).
  function pageLanguage() {
    var path = String(window.location.pathname).slice(portalPath.length);
    var segment = path.split("/")[1] || "";
    for (var code in WORDS) if (code.toLowerCase() === segment) return code;
    return null;
  }
  // The language the panel's in, null for the portal's default (or while that isn't known).
  function language() {
    if (onPortal) return pageLanguage();
    if (!offered) return null;
    var code = pick(wanted(), offered);
    return code && code !== offered[0] ? code : null;
  }
  // The panel's address in it: /de/widget (under the portal's path, /help/de/widget).
  function address(path) {
    var code = language();
    return portal + (code ? "/" + code.toLowerCase() : "") + path;
  }
  // The script's own words, in the panel's language (else the default's, once it's known).
  function say(key) {
    return WORDS[spoken()][key];
  }
  // The language the script's words are in (its \`lang\`, for screen readers on a site in another).
  function spoken() {
    var code = language() || (offered ? offered[0] : null);
    return WORDS.hasOwnProperty(code) ? code : "en";
  }

  var theme = script.getAttribute("data-theme") || settings.theme || "auto";
  if (!isTheme(theme)) theme = "auto";
  var themed = theme === "auto" ? "" : ":" + theme;
  var scheme = null;
  // Set by Tuti.setTheme: a panel whose page was loading may have missed it, so it's told again when it asks.
  var themeSet = false;
  function isDark() {
    if (theme !== "auto") return theme === "dark";
    return scheme ? scheme === "dark" : !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  }

  function css(el, styles) {
    for (var key in styles) el.style[key] = styles[key];
  }
  // Once the page is parsed, not just begun: elements added to a body still loading land among the page's own, before the
  // rest of it, where a page that hydrates (React) takes them for its own (a div for its div), fails, and removes them. An
  // async tag runs that early when the browser has it already, and React puts its async scripts in the head.
  // Queued on the loader's own state, not readyState: that's "interactive" before DOMContentLoaded (while the page's
  // defer and module scripts run, which may open the panel), when the panel isn't in the page yet.
  var placed = document.readyState !== "loading";
  var queued = [];
  if (!placed) {
    document.addEventListener("DOMContentLoaded", function () {
      placed = true;
      var waiting = queued;
      queued = [];
      // Each on its own: one that throws (reported, not swallowed) doesn't keep the rest from running.
      for (var i = 0; i < waiting.length; i++) {
        try {
          waiting[i]();
        } catch (error) {
          setTimeout(function () { throw error; });
        }
      }
    });
  }
  function whenBody(fn) {
    if (placed) fn(); else queued.push(fn);
  }

  // The launcher: a round button with an icon; its name is for screen readers and its tooltip.
  var label = "Feedback";
  // A translated label's language (launcher.lang from /api/widget/latest), set on the panels it names: a screen reader reads
  // their title in that language's voice. Null for one as written. Not on the button, whose name mixes the label with the
  // script's own words ("new updates") in the panel's language.
  var labelLang = null;
  var button = document.createElement("button");
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", "tuti-widget");
  css(button, {
    position: "fixed", right: "20px", bottom: "20px", zIndex: "2147483000",
    width: "56px", height: "56px", padding: "0", border: "0", borderRadius: "999px", cursor: "pointer",
    display: "flex", alignItems: "center", justifyContent: "center",
    boxShadow: "0 4px 14px rgba(0, 0, 0, 0.2)"
  });

  var ICONS = ${JSON.stringify(WIDGET_ICONS)};
  // A built-in icon (the chat bubble for any other name), drawn in the button's text colour; or the team's image.
  function newIcon(name, url) {
    var element;
    if (url) {
      element = document.createElement("img");
      element.src = url;
      element.alt = "";
      css(element, { width: "28px", height: "28px", objectFit: "contain" });
      return element;
    }
    var svg = "http://www.w3.org/2000/svg";
    var attributes = {
      viewBox: "0 0 24 24", width: "28", height: "28", fill: "none", stroke: "currentColor",
      "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true"
    };
    element = document.createElementNS(svg, "svg");
    for (var key in attributes) element.setAttribute(key, attributes[key]);
    var paths = ICONS.hasOwnProperty(name) ? ICONS[name] : ICONS.chat;
    for (var i = 0; i < paths.length; i++) {
      var path = document.createElementNS(svg, "path");
      path.setAttribute("d", paths[i]);
      element.appendChild(path);
    }
    return element;
  }
  var icon = button.appendChild(newIcon("chat"));
  // Focus the loader puts on the button itself (the popup gone from under it) isn't the visitor reaching for it (warm).
  var placingFocus = false;
  function focusButton() {
    placingFocus = true;
    button.focus();
    placingFocus = false;
  }

  // "New" dot, for an announcement this browser hasn't seen.
  var dot = document.createElement("span");
  css(dot, {
    position: "absolute", top: "0", right: "0", width: "12px", height: "12px", borderRadius: "999px",
    background: "oklch(0.705 0.187 47.6)", border: "2px solid #fff", display: "none"
  });
  button.appendChild(dot);
  function storage(fn) {
    try { return fn(window.localStorage); } catch (error) { return null; }
  }

  // The unseen status, for the dot and for the page (Tuti.unseen, Tuti.on("unseen")): whether the
  // latest announcement is newer than what this visitor has seen, or the team wrote to them (Messages).
  var unseen = false;
  var unseenMessages = 0;
  // Counts from the open panel, which knows best: a server answer asked for before the latest of them is old.
  var panelCounts = 0;
  var countReads = 0;
  // The project's support inbox is on: the team may have written to whoever the page signs in.
  var inbox = false;
  // A private portal: its latest announcement is only told to someone the page signs in who may read it.
  var privatePortal = false;
  // A newer announcement is for some reader groups only: /api/widget/seen says whether it's one the person the page signs in may read.
  var forGroups = false;
  // Everyone's latest, as /api/widget/latest said it.
  var everyones = null;
  var known = false;
  var latest = null;
  var seen = null;
  var listeners = [];
  function isUnseen() {
    return !!latest && (!seen || latest > seen);
  }
  function anyUnseen() {
    return isUnseen() || unseenMessages > 0;
  }
  // Parts the team turned off on the panel's Home (Customize → Widget): the page may still open them
  // (Tuti.open), so they count for it, but not for the launcher's dot: its panel doesn't lead to them.
  var hidden = [];
  function lights() {
    return (isUnseen() && hidden.indexOf("whatsNew") < 0) || (unseenMessages > 0 && hidden.indexOf("messages") < 0);
  }
  // Seen up to \`at\` (ISO times compare as strings): kept if it's later than what this browser had.
  function remember(at) {
    if (seen && seen >= at) return;
    seen = at;
    storage(function (s) { if (!(s.getItem(seenKey) >= at)) s.setItem(seenKey, at); });
  }
  function notify(callback) {
    try { callback(unseen); } catch (error) { console.error("Tuti widget: unseen callback failed", error); }
  }
  function setUnseen(value) {
    var changed = !known || value !== unseen;
    known = true;
    unseen = value;
    var lit = value && lights();
    dot.style.display = lit ? "block" : "none";
    button.setAttribute("aria-label", lit ? say("newUpdates").replace("{label}", function () { return label; }) : label);
    showPopup();
    if (changed) for (var i = 0; i < listeners.length; i++) notify(listeners[i]);
  }

  // The popup: the latest announcement as a card above the launcher (see the top). When this browser last loaded a page
  // with the widget, before this one: null the first time. This page view is recorded once /api/widget/latest answers,
  // as when that answer was made (\`now\`; a browser may reuse one for a minute, and it's the server's clock).
  var visitKey = "tuti:visit:" + slug;
  var popupKey = "tuti:popup:" + slug;
  var lastVisit = storage(function (s) { return s.getItem(visitKey); });
  function recordVisit(at) {
    storage(function (s) { s.setItem(visitKey, at); });
  }
  // Its slug, title, excerpt and cover (image), from /api/widget/latest with the popup on (\`everyonesCard\`), or from
  // /api/widget/seen for the person the page signs in (the newest they may read: a private portal's, or one for their groups).
  // \`cardFor\`: the latest announcement's time it's the card of; it shows only while that's the latest (\`latest\`).
  var announcement = null;
  var everyonesCard = null;
  var cardFor = null;
  // Entries closed here this page view (kept even where storage refuses the write).
  var closed = {};
  var popup = null;
  // Where focus came into the card from: with the launcher hidden, where it goes back to (the page's own button, say),
  // without scrolling the page to it.
  var popupFrom = null;
  function popupFocusBack() {
    if (hideLauncher && popupFrom && document.contains(popupFrom)) popupFrom.focus({ preventScroll: true });
    else focusButton();
  }
  var popupMore = null;
  var popupExcerpt = null;
  var popupClose = null;
  // The card's reactions (👍 ❤️ 🎉): everyone's counts, from /api/widget/latest, and which are this person's (\`mine\`), from
  // /api/widget/seen for someone the page signs in (\`reactor\`): only they may react. \`person\` counts the page switching
  // people, so a save that ends after it changes nobody's.
  var REACTIONS = [["thumbs_up", "\ud83d\udc4d"], ["heart", "\u2764\ufe0f"], ["tada", "\ud83c\udf89"]];
  var counts = {};
  var mine = [];
  var reactor = false;
  var person = 0;
  var pills = [];
  // Reactions being saved: one at a time each per person, so one person's two can't reach the server out of order (a click
  // meanwhile is dropped; the pill says it's busy). The next person may save while the last one's is on its way: their
  // answers can come back in either order, the count shown then off by one till the next load (ponytail: numbering saves,
  // if it's ever seen).
  var saving = {};
  // Saves of each reaction the server has answered with its count, so far: a count it gave outdates every guess before it.
  var answered = {};
  // In the shown card's counts, or another card's (\`from\`).
  function countOf(key, from) {
    from = from || counts;
    return typeof from[key] === "number" && from[key] > 0 ? from[key] : 0;
  }
  // From /api/widget/seen's answer for this person (null: nobody's signed in, or it failed).
  function heard(data) {
    reactor = !!data;
    mine = data && Array.isArray(data.reactions) ? data.reactions : [];
    paintPills();
  }
  // Hairline pills on the card's colour, the emoji in full colour; one of theirs in the accent's tint with an edge in it (the
  // panel's pills). A count once it's above zero. Signed out, the counts at full strength but not buttons to press.
  function paintPills() {
    var dark = isDark();
    var accent = button.style.background;
    for (var i = 0; i < pills.length; i++) {
      var pill = pills[i];
      var on = mine.indexOf(pill.key) >= 0;
      var n = countOf(pill.key);
      var shown = n.toLocaleString(spoken());
      pill.count.textContent = n > 0 ? shown : "";
      pill.count.style.display = n > 0 ? "inline" : "none";
      pill.el.disabled = !reactor;
      pill.el.title = reactor ? "" : say("signInToReact");
      pill.el.setAttribute("aria-pressed", on ? "true" : "false");
      pill.el.setAttribute("aria-busy", busy(pill.key) ? "true" : "false");
      pill.el.setAttribute("aria-label", (n > 0 ? say("reactWithCount").replace("{count, number}", shown) : say("reactWith")).replace("{emoji}", pill.emoji));
      var hover = reactor && pill.hover;
      css(pill.el, {
        cursor: reactor ? "pointer" : "default",
        color: dark ? "oklch(0.82 0.015 160.9)" : "oklch(0.45 0.014 58.1)",
        border: "1px solid " + (on ? accent : dark ? "rgba(255, 255, 255, 0.14)" : "rgba(0, 0, 0, 0.12)"),
        background: hover && !on ? (dark ? "rgba(255, 255, 255, 0.06)" : "rgba(0, 0, 0, 0.04)") : "transparent"
      });
      // Mixed where the browser can (an older one keeps the plain accent edge).
      if (on) css(pill.el, {
        color: "color-mix(in oklch, " + accent + " 70%, " + (dark ? "#fff" : "#000") + ")",
        borderColor: "color-mix(in oklch, " + accent + " 45%, transparent)",
        background: "color-mix(in oklch, " + accent + " " + ((dark ? 22 : 12) + (hover ? 6 : 0)) + "%, transparent)"
      });
    }
  }
  // Saves the state wanted (not a toggle, so a repeat can't undo it), shown at once; refused or failed, it goes back. A PUT,
  // which a release from before reactions refuses: never taken for "seen" (POST) there.
  // A save of this person's under way (one the last person left waiting on their token holds nobody up).
  function busy(key) {
    return !!saving[key] && saving[key].who === person;
  }
  function react(key) {
    if (!reactor || !getToken || !window.fetch || !announcement || busy(key)) return;
    var card = announcement;
    var who = person;
    var op = { who: who };
    saving[key] = op;
    var on = mine.indexOf(key) < 0;
    // The +1 or -1 the click shows (none taken off a count already at 0), undone if it isn't saved, unless the server's count
    // has come in since (it's the truth, without this one).
    var shown = Math.max(0, countOf(key) + (on ? 1 : -1)) - countOf(key);
    var since = answered[key] || 0;
    // The click's person's token, asked of the function that signed them in: a switch before it's in sends nothing.
    var tokenFor = getToken;
    var entry = announcement.slug;
    // The count is everyone's; which are theirs only while they're still who's here (a save that ends after the page switched
    // people changes nobody's).
    // Its card's own counts (\`counts\` is another card's after a switch): a save that ends then still settles there, so the
    // card shows the right count if it comes back in this page view.
    var own = counts;
    var settle = function (count, theirs) {
      if (saving[key] === op) delete saving[key];
      own[key] = Math.max(0, count);
      if (announcement !== card) return;
      if (theirs && who === person) mine = theirs;
      paintPills();
    };
    mine = on ? mine.concat([key]) : mine.filter(function (r) { return r !== key; });
    counts[key] = countOf(key) + shown;
    paintPills();
    Promise.resolve()
      .then(function () { return tokenFor(); })
      .then(function (token) {
        if (who !== person) throw new Error("someone else");
        if (typeof token !== "string" || !token) throw new Error("signed out");
        return fetch(api + "/api/widget/seen?project=" + encodeURIComponent(slug), {
          method: "PUT", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
          body: JSON.stringify({ entry: entry, reaction: key, reacted: on })
        });
      })
      .then(function (response) {
        if (!response.ok) throw new Error("refused");
        return response.json();
      })
      .then(function (data) {
        if (!data || !data.reactions || typeof data.reactions[key] !== "number") throw new Error("not saved");
        if (announcement === card) answered[key] = (answered[key] || 0) + 1;
        settle(data.reactions[key], null);
      })
      .catch(function () {
        settle(announcement !== card || (answered[key] || 0) === since ? countOf(key, own) - shown : countOf(key, own),
          on ? mine.filter(function (r) { return r !== key; }) : mine.concat([key]));
      });
  }
  // Lookups of what the person the page signs in has seen elsewhere, under way: no popup till they're back.
  var checking = 0;
  // On the portal's changelog, the announcement is on the page already (checked each time: the portal changes pages without
  // reloading the script, which hears it as the page changing).
  function onChangelog() {
    return onPortal && String(window.location.pathname).indexOf(portalPath + "/changelog") === 0;
  }
  // The entry this page view has shown: it may come back here (after the panel closes, say), never on another load,
  // even one that reuses this answer (cached a minute) and so still finds the announcement after the last visit.
  var popupShown = null;
  function popupWanted() {
    if (!announcement || display === "inline" || (hideLauncher && onPortal) || sidebar || opened || !known || checking || onChangelog() || !isUnseen() || hidden.indexOf("whatsNew") >= 0 ||
      !lastVisit || !(latest > lastVisit) || latest !== cardFor) return false;
    var key = announcement.slug;
    if (closed[key]) return false;
    if (popupShown === key) return true;
    if (storage(function (s) { return s.getItem(popupKey); }) === key) return false;
    popupShown = key;
    storage(function (s) { s.setItem(popupKey, key); });
    return true;
  }
  // Closed or read: never again for this entry in this browser.
  function dismissPopup() {
    var key = announcement.slug;
    storage(function (s) { s.setItem(popupKey, key); });
    closed[key] = true;
    showPopup();
  }
  // The card for the latest announcement at \`at\`: another entry's is a new card (a shown one is taken out first, and its
  // reactions' saves under way count for nothing here).
  function setCard(card, at) {
    cardFor = at;
    if ((card && card.slug) === (announcement && announcement.slug)) return;
    announcement = card;
    saving = {};
    answered = {};
    if (popup) {
      if (document.activeElement && popup.contains(document.activeElement)) popupFocusBack();
      if (popup.parentNode) popup.parentNode.removeChild(popup);
      popup = null;
    }
    showPopup();
  }
  function paintPopup() {
    var dark = isDark();
    css(popup, {
      background: dark ? "oklch(0.248 0.014 160.1)" : "#fff", color: dark ? "oklch(0.966 0.006 153.8)" : "oklch(0.216 0.006 56)",
      border: "1px solid " + edge(dark)
    });
    popupExcerpt.style.color = dark ? "oklch(0.82 0.015 160.9)" : "oklch(0.45 0.014 58.1)";
    // The launcher's own colours, which read on each other.
    css(popupMore, { background: button.style.background, color: button.style.color });
    paintPills();
  }
  function buildPopup() {
    popup = document.createElement("div");
    popupFrom = null;
    popup.addEventListener("focusin", function (event) {
      if (event.relatedTarget && !popup.contains(event.relatedTarget)) popupFrom = event.relatedTarget;
    });
    // For the page's CSS (the portal's and Tuti's app put it under their dialogs, as the launcher).
    popup.id = "tuti-popup";
    popup.setAttribute("role", "region");
    popup.setAttribute("aria-label", say("whatsNew"));
    popup.lang = spoken();
    css(popup, {
      position: "fixed", bottom: hideLauncher ? "20px" : "88px", zIndex: "2147483000", width: "min(300px, calc(100vw - 40px))", boxSizing: "border-box",
      borderRadius: "14px", overflowX: "hidden", overflowY: "auto", boxShadow: LIFT, textAlign: "left",
      font: "14px/1.4 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif", maxHeight: hideLauncher ? "calc(100vh - 40px)" : "calc(100vh - 108px)"
    });
    // Never taller than the screen above the launcher (a phone on its side): it scrolls, its Close in reach at the top.
    // With the launcher hidden, in its corner.
    popup.style.maxHeight = hideLauncher ? "calc(100dvh - 40px)" : "calc(100dvh - 108px)";
    var hasCover = typeof announcement.image === "string" && announcement.image;
    if (hasCover) {
      var cover = document.createElement("img");
      cover.src = announcement.image;
      cover.alt = "";
      css(cover, { display: "block", width: "100%", height: "auto", aspectRatio: "2 / 1", objectFit: "cover", margin: "0" });
      popup.appendChild(cover);
    }
    var text = document.createElement("div");
    css(text, { padding: "12px 16px 16px" });
    var title = document.createElement("div");
    title.textContent = announcement.title;
    // The card's own text in the language it's in, where the server says (the script's words around it in theirs).
    var cardLang = typeof announcement.lang === "string" && WORDS.hasOwnProperty(announcement.lang) ? announcement.lang : null;
    if (cardLang) title.lang = cardLang;
    css(title, { fontWeight: "600", fontSize: "15px", paddingRight: hasCover ? "0" : "28px", overflowWrap: "anywhere" });
    // A cover that doesn't load goes, and Close sits by the title then: it makes room.
    if (hasCover) cover.onerror = function () {
      if (cover.parentNode) cover.parentNode.removeChild(cover);
      title.style.paddingRight = "28px";
    };
    popupExcerpt = document.createElement("div");
    popupExcerpt.textContent = typeof announcement.excerpt === "string" ? announcement.excerpt : "";
    if (cardLang) popupExcerpt.lang = cardLang;
    css(popupExcerpt, { marginTop: "4px", display: "-webkit-box", webkitLineClamp: "2", webkitBoxOrient: "vertical", overflow: "hidden", overflowWrap: "anywhere" });
    popupMore = document.createElement("button");
    popupMore.type = "button";
    popupMore.textContent = say("readMore");
    css(popupMore, { display: "block", marginTop: "12px", padding: "6px 14px", border: "0", borderRadius: "999px", cursor: "pointer", font: "inherit", fontWeight: "600" });
    // Read, it's seen, here and (for someone signed in) on their other devices, as What's new would mark it.
    popupMore.addEventListener("click", function () {
      var key = announcement.slug;
      var at = latest;
      dismissPopup();
      remember(at);
      seenOnServer(at);
      setUnseen(anyUnseen());
      open({ entry: key }, hideLauncher && popupFrom ? popupFrom : button);
    });
    // Reacting doesn't open, close or mark the card seen.
    var row = document.createElement("div");
    css(row, { display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "12px" });
    pills = REACTIONS.map(function (reaction) {
      var pill = { key: reaction[0], emoji: reaction[1], el: document.createElement("button"), count: document.createElement("span"), hover: false };
      pill.el.type = "button";
      var emoji = document.createElement("span");
      emoji.textContent = reaction[1];
      emoji.setAttribute("aria-hidden", "true");
      css(emoji, { fontSize: "14px" });
      pill.el.appendChild(emoji);
      pill.el.appendChild(pill.count);
      css(pill.el, {
        display: "inline-flex", alignItems: "center", gap: "6px", height: "28px", padding: "0 10px", margin: "0", borderRadius: "999px",
        font: "inherit", fontSize: "13px", fontWeight: "500", lineHeight: "1", fontVariantNumeric: "tabular-nums", opacity: "1",
        transition: lessMotion && lessMotion.matches ? "none" : "background-color 150ms, border-color 150ms, transform 120ms"
      });
      var press = function (scale) { return function () { pill.el.style.transform = scale && reactor ? "scale(0.94)" : "none"; }; };
      pill.el.addEventListener("pointerenter", function () { pill.hover = true; paintPills(); });
      pill.el.addEventListener("pointerleave", function () { pill.hover = false; press(false)(); paintPills(); });
      pill.el.addEventListener("pointerdown", press(true));
      pill.el.addEventListener("pointerup", press(false));
      pill.el.addEventListener("click", function () { react(reaction[0]); });
      row.appendChild(pill.el);
      return pill;
    });
    counts = announcement.reactions && typeof announcement.reactions === "object" ? announcement.reactions : {};
    text.appendChild(title);
    if (popupExcerpt.textContent) text.appendChild(popupExcerpt);
    // Not on the portal's own pages: its readers sign in there by its cookie, which the script doesn't act with (they react
    // on the entry's page).
    if (!onPortal) text.appendChild(row);
    text.appendChild(popupMore);
    popup.appendChild(text);
    var x = document.createElement("button");
    x.type = "button";
    x.setAttribute("aria-label", say("close"));
    popupClose = x;
    css(x, {
      position: "absolute", top: "8px", right: "8px", width: "28px", height: "28px", padding: "0", border: "0", borderRadius: "999px",
      cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0, 0, 0, 0.55)", color: "#fff"
    });
    var xIcon = cross.cloneNode(true);
    xIcon.setAttribute("width", "16");
    xIcon.setAttribute("height", "16");
    x.appendChild(xIcon);
    x.addEventListener("click", function () {
      // With the launcher hidden, only focus that was on the card goes back (a tap that left it elsewhere stays there).
      var focused = !hideLauncher || (document.activeElement && popup.contains(document.activeElement));
      dismissPopup();
      if (focused) popupFocusBack();
    });
    popup.appendChild(x);
    whenBody(function () { if (popup) document.body.appendChild(popup); });
  }
  // Shown while it's wanted (checked again whenever what it depends on changes); not wanted, it's taken out of the page.
  function showPopup() {
    var wanted = popupWanted();
    if (wanted && !popup) {
      buildPopup();
      if (popup.animate && !(lessMotion && lessMotion.matches)) {
        popup.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: "ease-out" });
      }
    }
    if (!popup) return;
    if (!wanted) {
      // Taken out under someone's keyboard (a check elsewhere, the portal's changelog): their place is the launcher,
      // unless the panel is opening, which takes the focus itself.
      if (!opened && document.activeElement && popup.contains(document.activeElement)) popupFocusBack();
      if (popup.parentNode) popup.parentNode.removeChild(popup);
      popup = null;
      return;
    }
    css(popup, { right: onLeft ? "auto" : "20px", left: onLeft ? "20px" : "auto" });
    paintPopup();
  }


  var panel = document.createElement("div");
  panel.id = "tuti-widget";
  css(panel, {
    position: "fixed", zIndex: "2147483000", display: "none", overflow: "hidden"
  });
  // Closed, as it is until it opens (its page may be loading in it before: warm).
  panel.setAttribute("inert", "");
  // The team's launcher colour, once read: it's the same in light and dark.
  var ownColor = false;
  var HEX = /^#[0-9a-f]{6}$/i;
  // Brand colours from globals.css (the host page has none of our CSS), in the theme's mode.
  function paint() {
    var dark = isDark();
    if (!ownColor) css(button, { background: dark ? "oklch(0.759 0.168 154.6)" : "oklch(0.529 0.125 155)", color: dark ? "oklch(0.221 0.048 151.7)" : "#fff" });
    // A 1px ring outside the panel (a box-shadow, so the frame keeps its size) over a soft lift, so its edge shows on
    // a page of the same colour.
    css(panel, {
      background: dark ? "oklch(0.185 0.01 158.9)" : "oklch(0.994 0.007 88.6)",
      boxShadow: "0 0 0 1px " + edge(dark) + ", " + LIFT
    });
    if (popup) paintPopup();
  }
  paint();
  // On a phone the panel covers the page and its button: until its page says it's up with its own Close
  // (WidgetClose), the loader's own, so a page that doesn't come (offline, an error) can still be closed.
  var closable = false;
  var standIn = document.createElement("button");
  standIn.type = "button";
  standIn.setAttribute("aria-label", say("close"));
  standIn.lang = spoken();
  css(standIn, {
    position: "absolute", top: "calc(env(safe-area-inset-top) + 8px)", right: "8px", zIndex: "1", width: "36px", height: "36px",
    padding: "0", border: "0", borderRadius: "999px", cursor: "pointer", display: "none", alignItems: "center", justifyContent: "center",
    background: "rgba(0, 0, 0, 0.55)", color: "#fff"
  });
  var cross = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  var crossAttributes = { viewBox: "0 0 24 24", width: "20", height: "20", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "aria-hidden": "true" };
  for (var attribute in crossAttributes) cross.setAttribute(attribute, crossAttributes[attribute]);
  var crossPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
  crossPath.setAttribute("d", "M18 6 6 18M6 6l12 12");
  cross.appendChild(crossPath);
  standIn.appendChild(cross);
  standIn.addEventListener("click", function () { close(); });
  panel.appendChild(standIn);
  function showStandIn() {
    standIn.style.display = small && small.matches && !closable ? "flex" : "none";
  }
  // On a phone the open panel is the whole screen: the page under it is out of reach (Tab, a screen reader's
  // swipes) until it closes or the screen's wide again, what it adds meanwhile too (the button, once it's
  // set up). Only what the loader made inert is put back.
  var covered = [];
  // A modal the page has open (help opened from inside it) is the page's: covered, it would freeze with
  // nothing in reach to close it, so the page is left as it is then.
  // Whether an element is shown: not display: none, nor (as faded-out dialogs are) visibility: hidden or opacity 0.
  // Where the browser can't say (checkVisibility is new, Safari 17.4), by whether it has a box and isn't hidden.
  // \`faded\`: opacity 0 counts as shown (one fading in).
  function showing(element, faded) {
    // No box of its own (display: contents): shown if what's in it is.
    if (window.getComputedStyle && window.getComputedStyle(element).display === "contents") {
      for (var k = 0; k < element.children.length; k++) if (showing(element.children[k], faded)) return true;
      return false;
    }
    if (element.checkVisibility) return element.checkVisibility({ visibilityProperty: true, opacityProperty: !faded });
    if (element.getClientRects && element.getClientRects().length === 0) return false;
    if (!window.getComputedStyle) return true;
    if (window.getComputedStyle(element).visibility === "hidden") return false;
    if (!faded) for (var e = element; e; e = e.parentElement) if (window.getComputedStyle(e).opacity === "0") return false;
    return true;
  }
  // The modal of the page's that shows, if one does.
  function modalOpen() {
    // Only one showing: pages keep closed ones in their markup, marked all the same.
    var marked = document.querySelectorAll("[aria-modal]");
    for (var m = 0; m < marked.length; m++) {
      if (marked[m].getAttribute("aria-modal") === "true" && showing(marked[m])) return marked[m];
    }
    try {
      return document.querySelector("dialog:modal");
    } catch (error) {
      return null;
    }
  }
  // Whether the page is covered now: decided as the panel opens (left as it is while a modal of the page's
  // shows, covered once that closes), then kept till it closes. A modal the page opens later closes the panel:
  // its own trap (a native one's top layer too) would leave neither in reach.
  var covering = false;
  // Left uncovered for a modal of the page's: checked again a few times a second till it's gone (many close by
  // a class or style, which nothing else hears).
  var waitingOnModal = false;
  // Closed for a modal of the page's: what the loader had made inert. A library that saved it so as the modal
  // opened (Headless UI) makes it inert again as it closes; it's put back once the modal's gone.
  var released = [];
  function releaseAfterModal() {
    if (modalOpen()) {
      setTimeout(releaseAfterModal, 250);
      return;
    }
    for (var r = 0; r < released.length; r++) released[r].removeAttribute("inert");
    released = [];
  }
  function checkAgain() {
    if (waitingOnModal) return;
    waitingOnModal = true;
    setTimeout(function () {
      waitingOnModal = false;
      coverPage();
    }, 250);
  }
  // Modals of the page's that may be fading in (there, only their opacity hiding them), each since it was first
  // seen so: watched FADE_WAIT at most (one kept closed at opacity 0 isn't fading).
  var fading = [];
  var FADE_WAIT = 2000;
  // Whether one is fading in now, not for longer than a fade.
  function stillFading() {
    var now = new Date().getTime();
    var next = [];
    var waiting = false;
    var marked = document.querySelectorAll("[aria-modal]");
    for (var f = 0; f < marked.length; f++) {
      var modal = marked[f];
      if (modal.getAttribute("aria-modal") !== "true" || showing(modal) || !showing(modal, true)) continue;
      var since = now;
      for (var g = 0; g < fading.length; g++) if (fading[g].modal === modal) since = fading[g].since;
      next.push({ modal: modal, since: since });
      if (now - since < FADE_WAIT) waiting = true;
    }
    fading = next;
    return waiting;
  }
  function coverPage() {
    var cover = opened && !held && small && small.matches;
    var modal = cover && covering ? modalOpen() : null;
    if (modal) {
      if (released.length === 0) setTimeout(releaseAfterModal, 250);
      released = released.concat(covered);
      close(true);
      // Focus goes into it, unless it's there already: the page's own move in fails while the loader has it inert.
      var active = document.activeElement;
      if (!(active && modal.contains && modal.contains(active))) {
        var first = modal.querySelector && modal.querySelector('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
        if (!first && !modal.hasAttribute("tabindex")) modal.setAttribute("tabindex", "-1");
        (first || modal).focus();
      }
      return;
    }
    if (cover && !covering && modalOpen()) {
      checkAgain();
      return;
    }
    if (cover) {
      if (!covering) {
        covering = true;
        // For the page's CSS: while the panel is the whole screen (a portal gives up its scrollbar's room then).
        panel.setAttribute("data-covering", "");
        // In reach: a modal's library that made it inert (as it was, closed before) may have put that back.
        panel.removeAttribute("inert");
        layoutPanel();
      }
      // Covered again before a modal's library let go of them: the loader's again (theirs or not, inert now).
      for (var r = 0; r < released.length; r++) {
        released[r].setAttribute("inert", "");
        covered.push(released[r]);
      }
      released = [];
      var children = document.body ? document.body.children : [];
      for (var c = 0; c < children.length; c++) {
        var child = children[c];
        if (child !== panel && child !== backdrop && !child.hasAttribute("inert")) {
          child.setAttribute("inert", "");
          covered.push(child);
        }
      }
      // A modal of the page's fading in (wherever it is, covered with the rest meanwhile): checked again till it
      // shows, which closes the panel, so it's usable once it can be seen.
      if (stillFading()) checkAgain();
    } else {
      covering = false;
      panel.removeAttribute("data-covering");
      // Opened again, a modal still at opacity 0 may fade in then: watched afresh.
      fading = [];
      for (var u = 0; u < covered.length; u++) covered[u].removeAttribute("inert");
      covered = [];
    }
  }
  // The sidebar: a drawer over the button, with a backdrop that closes it on narrow screens
  // (where it covers most of the page); on wider ones the page stays usable beside it.
  var backdrop = document.createElement("div");
  // A phone's width: the sidebar gets a backdrop, the floating panel the whole screen.
  var small = window.matchMedia ? window.matchMedia("(max-width: 640px)") : null;
  var narrow = sidebar ? small : null;
  // Whether the panel is open: it stays on screen a moment after closing, as it animates away.
  var opened = false;
  // The button's side: bottom-right unless the project says bottom-left.
  var onLeft = false;
  function showBackdrop() {
    backdrop.style.display = narrow && narrow.matches && opened && !held ? "block" : "none";
  }
  // Bigger while it shows one item (an article, an API operation, a changelog entry: WIDGET_WIDE_MESSAGE), back as it
  // goes: a little wider, and as tall as the window allows rather than 720px at most, so there's room to read without
  // covering much more of the page (on a portal, its own search box beside it).
  var wide = false;
  function panelWidth(room) {
    return "min(" + (wide ? "560px" : "400px") + ", " + room + ")";
  }
  function panelHeight(screen) {
    var room = "max(min(360px, calc(" + screen + " - 112px)), calc(" + screen + " - 112px - var(--portal-header-height, 0px)))";
    return wide ? room : "min(720px, " + room + ")";
  }
  function widen(to) {
    if (to === wide) return;
    wide = to;
    // Growing or shrinking from the side it's pinned to, not jumping (unless the visitor asks for less motion): wider with a
    // slight overshoot, narrower without one, a little quicker.
    var settle = "cubic-bezier(0.32, 0.72, 0, 1)";
    panel.style.transition = moves()
      ? (wide ? "width 380ms cubic-bezier(0.34, 1.4, 0.64, 1)" : "width 280ms " + settle) + ", height 320ms " + settle
      : "";
    if (sidebar) panel.style.width = panelWidth("100vw");
    else layoutPanel();
  }
  // The panel's page is told once its size has stopped changing (a newer change's end too; at once without one): a screen
  // it opens waits for that, as the change would skip its move (a view transition).
  function tellResized() {
    var changing = panel.getAnimations ? panel.getAnimations().filter(function (a) { return a.transitionProperty === "width" || a.transitionProperty === "height"; }) : [];
    if (changing.length) {
      Promise.all(changing.map(function (a) { return a.finished.catch(function () {}); })).then(tellResized);
    } else if (frame && frame.contentWindow) {
      frame.contentWindow.postMessage({ type: ${JSON.stringify(WIDGET_RESIZED_MESSAGE)} }, origin);
    }
  }
  if (sidebar) {
    css(panel, { right: "0", top: "0", bottom: "0", zIndex: "2147483001", width: panelWidth("100vw") });
    css(backdrop, { position: "fixed", top: "0", right: "0", bottom: "0", left: "0", zIndex: "2147483001", display: "none", background: "rgba(0, 0, 0, 0.4)" });
    backdrop.addEventListener("click", function () { close(); });
    if (narrow) narrow.onchange = function () { showBackdrop(); showStandIn(); coverPage(); };
  } else {
    placePanel();
    if (small) small.onchange = placePanel;
  }
  // The floating panel: above the button, or on a phone the whole screen (over the button, its own close
  // button at the top). Pinned to the screen's edges there, so the browser's bars can't push it off screen.
  function placePanel() {
    showStandIn();
    coverPage();
    layoutPanel();
  }
  // Over a modal of the page's (help opened from inside it), a card, as on a wider screen: the modal stays in
  // sight, so it can be closed (a modal library blocks the panel too). The whole screen once the page is covered.
  function layoutPanel() {
    if (sidebar) return;
    if (small && small.matches && (covering || !opened)) {
      // Clear of the status bar and home indicator where the page runs under them (viewport-fit=cover):
      // the panel's page, in a frame, isn't told where they are.
      css(panel, {
        top: "0", right: "0", bottom: "0", left: "0", width: "auto", height: "auto", borderRadius: "0", zIndex: "2147483001", boxSizing: "border-box",
        paddingTop: "env(safe-area-inset-top)", paddingRight: "env(safe-area-inset-right)", paddingBottom: "env(safe-area-inset-bottom)", paddingLeft: "env(safe-area-inset-left)"
      });
      return;
    }
    css(panel, {
      paddingTop: "0", paddingRight: "0", paddingBottom: "0", paddingLeft: "0",
      top: "auto", bottom: hideLauncher ? "20px" : "88px", right: onLeft ? "auto" : "20px", left: onLeft ? "20px" : "auto",
      borderRadius: "14px", zIndex: "2147483000", width: panelWidth("calc(100vw - 40px)"), height: panelHeight("100vh"),
      transformOrigin: onLeft ? "bottom left" : "bottom right"
    });
    // The screen's height without the browser's bars, where it's known (iOS counts them in 100vh). On a Tuti portal, less
    // its header (--portal-header-height, PortalTop), so the panel never covers the header's buttons (Account, Sign in);
    // on a short window (a phone on its side) never under 360px for that, so it stays usable, over the header then.
    panel.style.height = panelHeight("100dvh");
  }
  // Opening, the panel grows out of the launcher's corner (a sidebar slides in from its edge); closing, the
  // reverse, then it's hidden. Not for visitors who ask for less motion (as they do now), nor where browsers
  // can't animate. Closing, it's inert at once: nothing in it can be clicked or focused on its way out.
  var lessMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  var motion = null;
  function moves() {
    return !!panel.animate && !(lessMotion && lessMotion.matches);
  }
  // Until the panel's page has loaded (HOLD_MS at most, if it's slow), the panel waits, hidden (nothing in it
  // can be clicked, focused or read out; the page isn't covered, nor dimmed), so what grows out of the corner is
  // the page, not an empty card that fills in after it.
  var HOLD_MS = 500;
  var held = null;
  var frameLoaded = false;
  // Where focus was as it opened: focus goes into the panel as it shows only if it's still there (or nowhere), not
  // taken from wherever the visitor has put it meanwhile.
  var heldFocus = null;
  function holdUntilLoaded() {
    heldFocus = document.activeElement;
    panel.style.visibility = "hidden";
    held = setTimeout(release, HOLD_MS);
  }
  function release() {
    if (!held) return;
    clearTimeout(held);
    held = null;
    panel.style.visibility = "";
    animate(true);
    showBackdrop();
    coverPage();
    tellShown(true);
    var active = document.activeElement;
    if (!active || active === heldFocus || active === document.body) frame.focus();
    heldFocus = null;
  }
  function animate(showing) {
    if (showing) panel.removeAttribute("inert"); else panel.setAttribute("inert", "");
    // Closed before it showed: there's nothing to animate away.
    if (held) {
      clearTimeout(held);
      held = null;
      panel.style.visibility = "";
      panel.style.display = "none";
      return;
    }
    if (!moves()) {
      if (motion) motion.cancel();
      motion = null;
      if (!showing) panel.style.display = "none";
      return;
    }
    // Turned around halfway: back from where it is, not from the other end.
    if (motion) {
      motion.reverse();
      return;
    }
    var away = sidebar
      ? { transform: "translateX(" + (onLeft ? "-" : "") + "100%)" }
      : small && small.matches
        ? { opacity: 0, transform: "translateY(24px)" }
        : { opacity: 0, transform: "translateY(16px) scale(0.94)" };
    var here = sidebar ? { transform: "none" } : { opacity: 1, transform: "none" };
    motion = panel.animate(showing ? [away, here] : [here, away], showing
      ? { duration: 260, easing: "cubic-bezier(0.16, 1, 0.3, 1)" }
      : { duration: 160, easing: "cubic-bezier(0.4, 0, 1, 1)" });
    motion.onfinish = function () {
      motion = null;
      if (!opened) panel.style.display = "none";
    };
  }
  whenBody(function () {
    if (sidebar) document.body.appendChild(backdrop);
    document.body.appendChild(panel);
  });


  // The button, unless the page has its own: as this browser last saw it, or once the settings are read, or after 3
  // seconds without them (in their place, or styled when they come).
  var shown = false;
  function showLauncher() {
    if (shown || hideLauncher) return;
    shown = true;
    whenBody(function () { document.body.appendChild(button); });
  }
  setTimeout(showLauncher, 3000);
  // The icon drawn, by name and address: the same one again isn't drawn anew (an image would blink).
  var drawn = "chat";
  // All of it each time (what \`launcher\` doesn't say is the default), as it may be put on over the look from last time.
  function setUp(launcher) {
    launcher = launcher || {};
    label = typeof launcher.label === "string" && launcher.label ? launcher.label : "Feedback";
    labelLang = typeof launcher.lang === "string" ? launcher.lang : null;
    button.title = label;
    button.setAttribute("aria-label", label);
    // The panels are named after the button that opens them, ones already on the page too.
    if (frame) named(frame);
    var mounted = document.querySelectorAll("[data-tuti-inline]");
    for (var m = 0; m < mounted.length; m++) if (mounted[m].__tutiFrame) named(mounted[m].__tutiFrame);
    var name = typeof launcher.icon === "string" ? launcher.icon : "chat";
    var image = name === "image" && typeof launcher.iconUrl === "string" ? launcher.iconUrl : null;
    if (drawn !== (image || name)) {
      drawn = image || name;
      var next = newIcon(name, image);
      button.replaceChild(next, icon);
      icon = next;
      // An image that doesn't load (deleted, offline): the chat bubble, not an empty button.
      next.onerror = function () {
        if (icon !== next) return;
        icon = newIcon("chat", null);
        button.replaceChild(icon, next);
      };
    }
    ownColor = typeof launcher.color === "string";
    if (ownColor) css(button, { background: launcher.color, color: launcher.textColor });
    paint();
    if ((launcher.position === "bottom-left") !== onLeft) {
      onLeft = !onLeft;
      css(button, { left: onLeft ? "20px" : "auto", right: onLeft ? "auto" : "20px" });
      if (sidebar) css(panel, { left: onLeft ? "0" : "auto", right: onLeft ? "auto" : "0" });
      else placePanel();
    }
    showLauncher();
  }
  // What /api/widget/latest says of how the widget looks: the project's colour scheme and languages, and the launcher.
  function dress(data) {
    scheme = data && (data.colorScheme === "light" || data.colorScheme === "dark") ? data.colorScheme : null;
    offered = data && Array.isArray(data.languages) ? data.languages.filter(function (code) { return WORDS.hasOwnProperty(code); }) : [];
    if (!offered.length) offered = null;
    relabel();
    setUp(data && data.launcher);
  }
  // Settles once what this visitor has seen is final: latest loaded, this browser's read, the person's looked up (or not).
  // The languages the card is asked in: the widget's (the portal's page's, there), else the browser's, first that's served.
  var asking = onPortal ? (pageLanguage() ? [pageLanguage()] : []) : wanted();
  var latestUrl = api + "/api/widget/latest?project=" + encodeURIComponent(slug) + (onPortal ? "&from=portal" : "") +
    (asking.length ? "&language=" + encodeURIComponent(asking.join(",")) : "");
  // How the widget looked as this browser last heard, drawn while that's asked again: only for the very same question (this
  // project, server and languages). Any script of the site's can write here, as an older release's did: only what a look can
  // be is taken (hex colours, an image of the server's own), and nothing in it stops the page (storage catches it).
  var lookKey = "tuti:look:" + slug;
  var lookDrawn = false;
  if (window.fetch) storage(function (s) {
    var look = JSON.parse(s.getItem(lookKey));
    var last = look && look.url === latestUrl && look.launcher;
    if (last && (last.color === null || (HEX.test(last.color) && HEX.test(last.textColor))) &&
      (last.icon !== "image" || String(last.iconUrl).indexOf(api + "/") === 0)) {
      dress(look);
      lookDrawn = true;
    }
  });
  var ready = (window.fetch ? fetch(latestUrl)
    // Refused: an answer with nothing in it, as for a project that's gone or renamed (which has no launcher). An outage, a rate
    // limit, no network, or a body that isn't JSON: no answer.
    .then(function (response) { return response.ok ? response.json() : response.status === 429 || response.status >= 500 ? null : {}; })
    .catch(function () { return null; }) : Promise.resolve(null))
    .then(function (data) {
      latest = data && typeof data.latest === "string" ? data.latest : null;
      everyones = latest;
      // Only the server's time: without an answer this visit saw nothing, so the last one still counts.
      var now = data && typeof data.now === "string" ? data.now : null;
      if (now) recordVisit(now);
      var entry = data && data.announcement;
      everyonesCard = entry && typeof entry.slug === "string" && typeof entry.title === "string" ? entry : null;
      announcement = everyonesCard;
      cardFor = everyones;
      inbox = !!(data && data.inbox === true);
      privatePortal = !!(data && data.private === true);
      forGroups = !!(data && data.groups === true);
      hidden = data && Array.isArray(data.hidden) ? data.hidden : [];
      // Without an answer, a button already drawn stays as it is under the pointer, and what's kept is asked from again.
      if (data || !lookDrawn) dress(data);
      if (data) storage(function (s) {
        if (data.launcher) s.setItem(lookKey, JSON.stringify({ url: latestUrl, launcher: data.launcher, colorScheme: data.colorScheme, languages: data.languages }));
        else s.removeItem(lookKey);
      });
      var stored = storage(function (s) { return s.getItem(seenKey); });
      if (stored) remember(stored);
      if (isUnseen() || ((inbox || privatePortal || forGroups) && getToken)) return checkElsewhere();
      setUnseen(false);
    });

  // People the page signs in (Tuti.identify): up to when they've seen announcements on any
  // device, or with \`at\`, that they've now seen them up to \`at\` too. A fresh token each time,
  // sent to Tuti's API only; null without one, or if it fails.
  function seenOnServer(at) {
    if (!getToken || !window.fetch) return Promise.resolve(null);
    var asked = panelCounts;
    // The latest status read only: an older answer that arrives after it is old too.
    var read = at ? countReads : ++countReads;
    var who = person;
    return Promise.resolve()
      .then(function () { return getToken(); })
      .then(function (token) {
        if (typeof token !== "string" || !token) {
          // Nobody's signed in now: the team's messages to whoever was aren't theirs.
          if (!at && asked === panelCounts && read === countReads) unseenMessages = 0;
          if (!at && privatePortal && read === countReads) latest = null;
          if (!at && forGroups && read === countReads) latest = everyones;
          return null;
        }
        // With everyone's card: which reactions on it are theirs; and the languages their own card's asked in.
        return fetch(api + "/api/widget/seen?project=" + encodeURIComponent(slug) + (!at && everyonesCard ? "&entry=" + encodeURIComponent(everyonesCard.slug) : "") +
          (!at && asking.length ? "&language=" + encodeURIComponent(asking.join(",")) : ""), at
          ? { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify({ at: at }) }
          : { headers: { authorization: "Bearer " + token } })
          .then(function (response) { return response.ok ? response.json() : null; });
      })
      .then(function (data) {
        if (data && typeof data.messages === "number" && asked === panelCounts && read === countReads) unseenMessages = data.messages;
        if (!at && privatePortal && read === countReads) latest = data && typeof data.latest === "string" ? data.latest : null;
        // Theirs, with their groups' (never older than everyone's, which they may read too).
        if (!at && forGroups && read === countReads) latest = data && typeof data.latest === "string" && !(everyones && everyones >= data.latest) ? data.latest : everyones;
        if (!at && read === countReads && who === person) {
          // Their card, when it's the latest's (a private portal's, or a newer one for their groups); else everyone's.
          var card = data && data.announcement;
          var theirs = !!card && typeof card.slug === "string" && typeof card.title === "string" && !!latest && data.latest === latest;
          setCard(theirs ? card : everyonesCard, theirs ? latest : everyones);
          // Their reactions: on their card (\`cardReactions\`), or on everyone's, the entry asked about.
          heard(data && (theirs ? { reactions: data.cardReactions } : data));
        }
        return data && typeof data.seen === "string" ? data.seen : null;
      })
      .catch(function () {
        if (!at && read === countReads && who === person) {
          setCard(everyonesCard, everyones);
          heard(null);
        }
        return null;
      });
  }
  // Unseen in this browser: maybe they've seen it on another device; and the team's messages to them.
  function checkElsewhere() {
    checking++;
    showPopup();
    return seenOnServer().then(function (at) {
      checking--;
      if (at) remember(at);
      setUnseen(anyUnseen());
    });
  }

  var TABS = { home: "", messages: "?tab=messages", docs: "?tab=docs", feedback: "?tab=feedback", "whats-new": "?tab=whats-new" };
  function tabQuery(tab) {
    if (tab && !TABS.hasOwnProperty(tab)) console.error("Tuti widget: tab is one of home, messages, docs, feedback or whats-new");
    return TABS.hasOwnProperty(tab) ? TABS[tab] : null;
  }
  // A panel's frame at \`path\` (/widget?tab=docs), in the panel's language: its address there.
  /** Names an element after the launcher: its label, in its language where that's a translation's. */
  function named(element) {
    element.title = label;
    if (labelLang) element.setAttribute("lang", labelLang); else element.removeAttribute("lang");
  }
  function newFrame(path) {
    var element = document.createElement("iframe");
    // Before its address (a frame's allowance counts from its load): the widget's "Attach a screenshot" captures this tab,
    // and its copy buttons (an API operation's Copy page and examples) write to the clipboard.
    element.setAttribute("allow", "display-capture; clipboard-write");
    // What it was given, as given (a browser's src may be written otherwise): it's in another language when that changes.
    element.__tutiPath = path;
    element.__tutiAt = element.src = address(path);
    // Each page it's given counts (sendToken drops an answer asked for by one before).
    element.__tutiVisit = 1;
    element.addEventListener("load", function () { element.__tutiLoaded = true; });
    named(element);
    css(element, { width: "100%", height: "100%", border: "0", display: "block" });
    return element;
  }
  var frame;
  var returnFocus;

  // Opens the panel, at a tab or a docs article if asked (otherwise where it was), or with its assistant asking
  // \`ask\` (true: just open, with \`turn\`, a question and answer to follow up on, if any; over Home, the first time);
  // closing it gives focus back to \`from\`.
  function open(options, from) {
    var article = options && typeof options.article === "string" ? options.article : "";
    var ask = options && (typeof options.ask === "string" || options.ask === true) ? (options.ask === true ? "" : options.ask.slice(0, ${MAX_QUESTION})) : null;
    var query =
      ask !== null ? (frame ? null : TABS.home)
      : article ? "?tab=docs&article=" + encodeURIComponent(article)
      // An update by its slug, or by its number as before slugs (the panel finds it there only where that was its address).
      : options && ((typeof options.entry === "string" && options.entry) || (typeof options.entry === "number" && options.entry > 0 && options.entry % 1 === 0))
        ? "?tab=whats-new&entry=" + encodeURIComponent(String(options.entry))
      : tabQuery(options && options.tab);
    // Asked by message, never by reloading (nothing in the panel is lost, an answer still coming), once it's listening:
    // the latest ask waits for that.
    // Opened for something else, an ask still waiting isn't wanted any more.
    // A turn comes only with \`ask: true\` (the portal's follow-up: the reader asks next), never with a question of its own.
    pendingAsk = ask === null ? null : { type: ${JSON.stringify(WIDGET_ASK_MESSAGE)}, ask: ask, turn: options.ask === true && options.turn && typeof options.turn === "object" ? options.turn : null };
    var path = "/widget" + (query || "");
    if (!frame) {
      makeFrame(path);
    } else if (query !== null) {
      go(path);
    } else if (onPortal && frame.__tutiAt !== address(frame.__tutiPath)) {
      // On the portal, a page in another language since: the panel in it.
      go(frame.__tutiPath);
    }
    // Once it's where it's going: a page it moved to (another language) listens anew, so the ask waits for that one.
    if (pendingAsk && listening) sendAsk();
    showStandIn();
    used = true;
    if (!opened) {
      returnFocus = from;
      opened = true;
      panel.style.display = "block";
      if (!frameLoaded && moves()) holdUntilLoaded(); else animate(true);
      showPopup();
    }
    // Held hidden, it isn't shown yet (release says so): its page mustn't see replies the visitor can't.
    if (!held) tellShown(true);
    showBackdrop();
    coverPage();
    layoutPanel();
    button.setAttribute("aria-expanded", "true");
    frame.focus();
  }

  // The floating panel's frame, its page at \`path\`.
  function makeFrame(path) {
    // A page loading in it: until it says it can close itself, the loader's Close is there (on a phone).
    closable = false;
    frame = newFrame(path);
    loading = frame.src;
    settled = false;
    // Named before it's in the page, so its first page has the name too.
    frame.name = ${JSON.stringify(WIDGET_PANEL_NAME)} + themed;
    panel.appendChild(frame);
    frame.addEventListener("load", function () {
      frameLoaded = true;
      settled = true;
      release();
    });
  }
  // The panel's page starts loading as the visitor reaches for the launcher (the pointer over it, a touch on it, the keyboard's
  // focus), so it's there by the click and the panel opens at once. Never on its own (on load, when idle): that would be a
  // panel's page for every view of every page of the site. Until it opens it's a closed panel: not shown, nor told it is.
  function warm() {
    if (!frame) makeFrame("/widget");
  }
  button.addEventListener("pointerenter", warm);
  button.addEventListener("pointerdown", warm);
  button.addEventListener("focus", function () {
    if (!placingFocus) warm();
  });
  // Opened at least once: until then the visitor hasn't seen its page, which may still move (another language, or what
  // the panel's opened for), held hidden until the page it moved to has loaded.
  var used = false;

  // The ask waiting for the floating panel's assistant, sent once it's listening.
  var listening = false;
  var pendingAsk = null;
  // The page the floating panel was last given: until a page has loaded in it since, only that one may say it's listening
  // (not the one on its way out); after, whichever page it's on (it may have gone to another itself).
  var loading = null;
  var settled = false;
  function sameAddress(a, b) {
    try {
      return new URL(a).href === new URL(b).href;
    } catch (error) {
      return false;
    }
  }
  // The floating panel to another page.
  function go(path) {
    closable = false;
    // Another page: an ask waits for that one to listen, not the one on its way out (which may still say it is).
    listening = false;
    frame.__tutiPath = path;
    loading = frame.__tutiAt = address(path);
    frame.__tutiVisit++;
    frame.__tutiBusy = false;
    settled = false;
    if (!used) frameLoaded = false;
    frame.src = loading;
    showStandIn();
  }
  // Whether a panel may move to its page in another language: only while that page is still loading and hasn't been asked
  // a question. One that has loaded, or is answering one, may be in use (an idea half typed, an answer coming), so it
  // stays, and its next page is in the language. Being handed a token doesn't matter: the moved page asks for its own.
  function movable(to) {
    return to === frame ? !used || (!settled && !frame.__tutiBusy) : !to.__tutiLoaded;
  }
  // Panels in another language than the widget's now (given a page before it was known, or before the token said it), to
  // that page in it, where they may move.
  function repoint() {
    if (frame && movable(frame) && frame.__tutiAt !== address(frame.__tutiPath)) go(frame.__tutiPath);
    var mounts = document.querySelectorAll("[data-tuti-inline]");
    for (var i = 0; i < mounts.length; i++) {
      var inline = mounts[i].__tutiFrame;
      if (inline && movable(inline) && inline.__tutiAt !== address(inline.__tutiPath)) moveInline(inline);
    }
  }
  function moveInline(inline) {
    inline.__tutiAt = inline.src = address(inline.__tutiPath);
    inline.__tutiVisit++;
    inline.__tutiLoaded = false;
  }
  // The script's own words, in the panel's language now; its panels at its address.
  function relabel() {
    standIn.setAttribute("aria-label", say("close"));
    standIn.lang = spoken();
    if (popup) {
      popup.lang = spoken();
      popup.setAttribute("aria-label", say("whatsNew"));
      popupMore.textContent = say("readMore");
      popupClose.setAttribute("aria-label", say("close"));
      paintPills();
    }
    if (known) setUnseen(unseen);
    repoint();
  }
  function sendAsk() {
    if (!pendingAsk || !frame || !frame.contentWindow) return;
    frame.contentWindow.postMessage(pendingAsk, origin);
    pendingAsk = null;
    // Asked a question: its answer may be on its way, so it's in use (repoint leaves it) till it's given another page.
    frame.__tutiBusy = true;
  }

  // The floating panel, whether it's on screen: only then does it count the team's replies as seen.
  function tellShown(shown) {
    if (frame && frame.contentWindow) frame.contentWindow.postMessage({ type: ${JSON.stringify(WIDGET_SHOWN_MESSAGE)}, shown: shown }, origin);
  }

  // \`leaveFocus\`: closed for a modal of the page's, where focus goes instead.
  function close(leaveFocus) {
    // Closed, nor is an ask still waiting for the panel.
    pendingAsk = null;
    if (!opened) return;
    opened = false;
    animate(false);
    tellShown(false);
    showBackdrop();
    // Back in reach before focus goes back to it.
    coverPage();
    button.setAttribute("aria-expanded", "false");
    showPopup();
    if (!leaveFocus) (returnFocus && returnFocus.focus && document.contains(returnFocus) ? returnFocus : button).focus();
  }

  button.addEventListener("click", function () {
    if (!opened) open(null, button); else close();
  });
  // Contextual help: any element with data-tuti-article, now or added later.
  document.addEventListener("click", function (event) {
    // Modified clicks (new tab, new window, download) and ones the page already handled stay the page's.
    if (event.defaultPrevented || event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var target = event.target;
    var element = target && target.closest ? target.closest("[data-tuti-article]") : null;
    if (!element) return;
    event.preventDefault();
    // On a page still loading, once its panel is in it, as Tuti.open.
    whenBody(function () { open({ article: element.getAttribute("data-tuti-article") }, element); });
  });
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") whenBody(function () { close(); });
  });

  // Inline: the panel in each of the page's data-tuti-inline elements, at the tab it names, also in
  // ones added later (single-page apps). display=inline, and the iframe's name (which stays with
  // it as it navigates), tell the panel there's nothing to close.
  function mountInline() {
    var elements = document.querySelectorAll("[data-tuti-inline]");
    for (var i = 0; i < elements.length; i++) {
      if (elements[i].__tutiFrame) continue;
      var query = tabQuery(elements[i].getAttribute("data-tuti-inline"));
      var inline = newFrame("/widget" + (query ? query + "&" : "?") + "display=inline");
      inline.name = ${JSON.stringify(WIDGET_INLINE_NAME)} + themed;
      inline.style.minHeight = "500px";
      elements[i].__tutiFrame = elements[i].appendChild(inline);
    }
  }
  // The panel whose window sent a message: the floating one, or that of a mount in the page now
  // (read from the page each time, so a removed mount is forgotten and one put back counts again).
  function frameOf(source) {
    if (frame && frame.contentWindow === source) return frame;
    var elements = document.querySelectorAll("[data-tuti-inline]");
    for (var i = 0; i < elements.length; i++) {
      if (elements[i].__tutiFrame && elements[i].__tutiFrame.contentWindow === source) return elements[i].__tutiFrame;
    }
    return null;
  }
  whenBody(function () {
    mountInline();
    if (window.MutationObserver) {
      // Elements added (inline panels; what to cover), and a modal of the page's opened or closed in place.
      new window.MutationObserver(function () {
        mountInline();
        coverPage();
        // Another page of a single-page site (the portal's changelog), maybe.
        if (popup && onChangelog()) showPopup();
      }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-modal", "open", "hidden"] });
    }
  });
  var getToken = typeof settings.identify === "function" ? settings.identify : null;
  window.Tuti = {
    identify: function (fn) {
      if (typeof fn !== "function") {
        console.error("Tuti widget: Tuti.identify takes a function that returns a sign-in token");
        return;
      }
      getToken = fn;
      // The last person's language counts on a page that signs people in (wanted): the script's words in it.
      relabel();
      // Read before it's reset below: a count from a panel means the team writes to people here, even
      // if the inbox flag the script read is from before it was turned on.
      // A lookup still out counts too: its answer is the last person's, dropped, so the new person's is asked for.
      var check = unseen || inbox || privatePortal || forGroups || checking > 0;
      // Someone else, maybe: the team's messages counted so far were to whoever was before (counts
      // already on their way are too, so they're old now). Their own count comes from the server or a panel.
      unseenMessages = 0;
      // A private portal's latest announcement was told to whoever was: the new person's comes from the server.
      if (privatePortal) latest = null;
      // So was a newer one for some groups: back to everyone's till the new person's is read.
      if (forGroups) latest = everyones;
      panelCounts++;
      // Their reactions are read anew (with what they've seen, below): never the last person's meanwhile. Nor their card.
      person++;
      setCard(everyonesCard, everyones);
      heard(null);
      if (known) setUnseen(anyUnseen());
      // Panels already on the page trade the new person's token for their own (a panel kept the one it
      // had, the previous person's, until it reloads).
      if (frame) sendToken(frame);
      var mounts = document.querySelectorAll("[data-tuti-inline]");
      for (var i = 0; i < mounts.length; i++) {
        if (mounts[i].__tutiFrame) sendToken(mounts[i].__tutiFrame);
      }
      // Signed in after the status was worked out: they may have seen it elsewhere, and the team may have written.
      if (check) {
        var lookup = checkElsewhere();
        ready = ready.then(function () { return lookup; });
      }
    },
    // \`returnFocus\` (the portal's own): where focus goes back to on closing, for a panel opened from a dialog of the page's.
    // On a page still loading, once its panel is in it (whenBody runs them in order), so focus and covering the page work.
    open: function (options) {
      var back = options && options.returnFocus;
      var from = back && back.nodeType === 1 && document.contains(back) ? back : document.activeElement;
      whenBody(function () { open(options, from); });
    },
    close: function () { whenBody(function () { close(); }); },
    // Light, dark or auto (the project's colour scheme), for sites that switch theirs without a reload.
    setTheme: function (value) {
      if (!isTheme(value)) return;
      theme = value;
      themed = theme === "auto" ? "" : ":" + theme;
      themeSet = true;
      paint();
      if (frame) tellTheme(frame);
      var mounts = document.querySelectorAll("[data-tuti-inline]");
      for (var i = 0; i < mounts.length; i++) {
        if (mounts[i].__tutiFrame) tellTheme(mounts[i].__tutiFrame);
      }
    },
    unseen: function () {
      return unseen;
    },
    on: function (name, callback) {
      if (name !== "unseen" || typeof callback !== "function") {
        console.error("Tuti widget: Tuti.on takes \\"unseen\\" and a function");
        return;
      }
      listeners.push(callback);
      if (known) notify(callback);
    }
  };

  // A panel's page takes the theme now and renames its own frame, so the pages after it have it too (renaming the
  // iframe from here doesn't reach its page in Chromium).
  function tellTheme(to) {
    if (to.contentWindow) to.contentWindow.postMessage({ type: ${JSON.stringify(WIDGET_THEME_MESSAGE)}, theme: theme }, origin);
  }

  // Hands a panel a fresh sign-in token, only ever to the portal's origin. Only the newest it asked
  // for: an older one the app answers later may be for someone signed in before.
  // With nobody signed in (no identify, or it gives no token), it says so: token null, so the panel
  // knows not to wait for one before someone writes as a visitor.
  function sendToken(to) {
    var target = to.contentWindow;
    var tell = function (token) {
      target.postMessage({ type: ${JSON.stringify(WIDGET_IDENTIFY_MESSAGE)}, token: token }, origin);
    };
    if (!getToken) return tell(null);
    // Asking the app for one, however long it takes: the panel waits for it instead of giving up on a sign-in.
    target.postMessage({ type: ${JSON.stringify(WIDGET_IDENTIFY_MESSAGE)}, asking: true }, origin);
    var asked = (to.__tutiAsked = (to.__tutiAsked || 0) + 1);
    // The page that asked: given another since (moved, even back to the same address), that one asks for its own.
    var visit = to.__tutiVisit;
    // Or taken out of the page meanwhile (an inline mount removed): its answer counts for nothing.
    var gone = function () { return asked !== to.__tutiAsked || to.__tutiVisit !== visit || frameOf(target) !== to; };
    Promise.resolve()
      .then(function () { return getToken(); })
      .then(
        function (token) {
          if (gone()) return;
          var given = typeof token === "string" && token ? token : null;
          learnLocale(given);
          // Learning the language moved it (relabel): its new page asks.
          if (gone()) return;
          // In another language now, where it may move (movable): the panel's page in it, which asks for a token of its own
          // once it's ready. One in use gets the token where it is, its next page in the language.
          if (movable(to) && to.__tutiAt !== address(to.__tutiPath)) {
            if (to === frame) go(frame.__tutiPath); else moveInline(to);
            return;
          }
          tell(given);
        },
        function (error) {
          console.error("Tuti widget: identify failed", error);
          if (!gone()) tell(null);
        }
      );
  }

  // The person's language from their token's \`locale\` claim (read, not checked: it only picks the panel's language; Tuti
  // checks the token itself), where the site sets none. Null: nobody's signed in.
  function learnLocale(token) {
    if (onPortal || locale) return;
    var claimed = null;
    try {
      // A whole compact JWT only (header, claims, signature): anything else carries no locale.
      var parts = token.split(".");
      if (parts.length !== 3) throw new Error("not a token");
      var part = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      var claims = JSON.parse(atob(part + "===".slice((part.length + 3) % 4)));
      if (claims && typeof claims.locale === "string" && TAG.test(claims.locale)) claimed = claims.locale;
    } catch (error) {
      claimed = null;
    }
    if (claimed === personLocale) return;
    personLocale = claimed;
    relabel();
    storage(function (s) { if (claimed) s.setItem(personKey, claimed); else s.removeItem(personKey); });
  }

  // From a panel (another origin): close (the close button, Escape), ready-for-a-token and seen.
  window.addEventListener("message", function (event) {
    if (!event.source || event.origin !== origin) return;
    var from = frameOf(event.source);
    if (!from) return;
    // Only the floating panel closes; an inline one has nothing to close.
    if (event.data === ${JSON.stringify(WIDGET_CLOSE_MESSAGE)}) { if (from === frame) close(); }
    else if (event.data === ${JSON.stringify(WIDGET_CLOSABLE_MESSAGE)} || (event.data && event.data.type === ${JSON.stringify(WIDGET_CLOSABLE_MESSAGE)})) {
      if (from === frame) {
        // Up with its own Close, or going away (the next page may not have one).
        closable = event.data === ${JSON.stringify(WIDGET_CLOSABLE_MESSAGE)};
        showStandIn();
      }
    }
    else if (event.data && event.data.type === ${JSON.stringify(WIDGET_ASK_READY_MESSAGE)}) {
      if (from === frame && event.data.listening === false) listening = false;
      else if (from === frame && (settled || sameAddress(event.data.href, loading))) {
        listening = true;
        sendAsk();
      }
    }
    else if (event.data && event.data.type === ${JSON.stringify(WIDGET_READY_MESSAGE)}) {
      sendToken(from);
      // Closed while it loaded: it couldn't hear that then.
      if (from === frame) tellShown(opened && !held);
    }
    else if (event.data && event.data.type === ${JSON.stringify(WIDGET_SEEN_MESSAGE)} && (event.data.ask === true || typeof event.data.at === "string")) {
      var data = event.data;
      var visit = function () {
        // Asked: the dot's time, before this visit.
        if (data.ask === true && from.contentWindow) from.contentWindow.postMessage({ type: ${JSON.stringify(WIDGET_SEEN_BEFORE_MESSAGE)}, seen: seen }, origin);
        if (typeof data.at !== "string") return;
        remember(data.at);
        seenOnServer(data.at);
        // The panel may have been rendered before a newer announcement than the one it showed.
        setUnseen(anyUnseen());
      };
      // Asked, once what they've seen is final, so the answer isn't an early guess.
      if (data.ask === true) ready.then(visit); else visit();
    }
    else if (event.data && event.data.type === ${JSON.stringify(WIDGET_THEME_ASK_MESSAGE)}) {
      if (themeSet) tellTheme(from);
    }
    else if (event.data && event.data.type === ${JSON.stringify(WIDGET_WIDE_MESSAGE)}) {
      if (from === frame) {
        widen(event.data.wide === true);
        tellResized();
      }
    }
    else if (event.data && event.data.type === ${JSON.stringify(WIDGET_UNSEEN_MESSAGES)} && typeof event.data.count === "number") {
      unseenMessages = event.data.count;
      panelCounts++;
      setUnseen(anyUnseen());
    }
  });
})();
`
    // Our comments stay here: a third of the script, on every customer's page. Whole lines only, never one that shares its line
    // with code (an address in a string has // too).
    .replace(/^[ \t]*\/\/.*\n/gm, "");
}
