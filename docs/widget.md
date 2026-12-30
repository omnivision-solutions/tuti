# Widget

A button on your site that opens a panel with your project's feedback form, what's
new (the changelog), your docs once you've published articles, and Messages to your team
once you turn Messages on (see [Messages](#messages)). It opens at Home: first "Send us a message", with up to
three of your team's faces (whoever answered most in the last 30 days, then those with a photo), "Usually replies in …" (the median time to the team's first
reply over the last 30 days' conversations, once at least five were answered) and what looks like a message box ("Write a message…"):
the card opens a new message on a screen of its own ("What can we help you with?", the box at the bottom, Back to Home), and once
it's sent the conversation opens in Messages; then a search of your docs, with the three articles read most across your docs in the last 30 days that
the visitor may read; then "Share feedback", which opens Feedback; then the latest update, its cover and title ("See all" opens
Updates). Above the cards, scrolling with them, the greeting: for people your page signs in ([Tuti.identify](sso.md#in-the-widget)), "Hi <first name>", and under the cards come the news of ideas
they posted or voted on (moved to Planned, In progress or Completed in the last 30 days,
three at most, each with its status, when it moved and its votes), then your quick links. The tabs, Home,
Feedback, Updates (your changelog, a card per update), Help (your help center; Search and, with Tuti AI on, Ask AI are icons in its header, as Feedback's Filter and Search) and Messages, are at the bottom of the panel, with
"Powered by tuti" under them unless your project hides it (Settings → Branding). Add one
script tag anywhere in your pages:

```html
<script src="https://tuti.so/api/widget.js" data-project="acme" async></script>
```

`data-project` is your project's URL name. The panel is your portal's `/widget` page in
an iframe, so your site's styles can't reach it and it needs no API key.

## Launcher

The launcher is a round button with an icon. In the Tuti app, your project's
**Settings → Widget** (owners and admins) sets:

- **Name** (default "Feedback", up to 30 characters): what screen readers say, and
  the button's tooltip; the panel it opens has the same name. It isn't shown on the button.
- **Colour** (default the portal's accent colour, Settings → Branding, or the Tuti green where the accent wouldn't
  stand out on both light and dark pages; the icon on it is black or white, whichever reads better).
- **Position**: bottom right or bottom left.
- **Icon**: a chat bubble (the default), a question mark, a megaphone, a light bulb, or an
  image you upload (a square one with a transparent background works best; it shows at 28
  pixels). On tuti.so, picking one other than the chat bubble needs the Pro plan; a project
  that moves to the free plan keeps its choice, and the launcher shows the chat bubble until
  the plan is back. Self-hosted, every project can pick one.
- **Show on your portal** (on by default): the launcher on every page of your Tuti portal too,
  opening the same panel as on your site (under your site's path too, for a portal there). A
  `widget.js` your portal's Custom code adds gives way to it, so set the portal's widget here (its
  options, and `TutiSettings`, don't apply on the portal). With this turned off, it brings the
  launcher back, unless it hides the launcher itself (`data-hide-launcher`, `hideLauncher`, an inline display).
  Your portal's Ask AI is the widget's assistant either way: turned off, the portal still loads
  the widget, without its launcher, and opens it only when a reader asks the AI or contacts the team
  (Contact us at an article's end opens its Messages).

A browser that has shown the button before draws it at once as it last looked (kept in your site's `localStorage` as
`tuti:look:<project>`: the button's settings, your portal's languages and default theme, and the languages they were asked
in; nothing about who's visiting) and puts right anything you've changed since a moment later. The script itself is read
again an hour after a browser last did: for a day after that hour, a page view runs the copy the browser has and the next
one the new one.

And the **Panel**, what its Home shows:

- **Greeting** and **Heading** (up to 60 characters each): the lines at its top. Left empty,
  they're "Hi there 👋" (with the person's first name once your page signs them in) and "How can
  we help?".
- **Tabs**: **Help center**, **Feedback** and **Updates**, a switch each, on by default.
  Turned off, a part's card leaves Home and its tab leaves the bar, and
  it no longer lights the launcher's "new" dot. Your own code can still open it (`Tuti.open`), and
  it still counts in `Tuti.unseen()`, for a dot of your own. With Feedback off, the
  docs' assistant doesn't offer "Post feedback".
- **Messages** (in Tabs): the one switch for chat with your team, off for a new project. Off, there's
  no Messages anywhere: not on Home, in the bar, by `Tuti.open`, nor "Ask a person" after a Tuti AI
  answer (here or on the portal).
- **Tuti AI answers first** (on by default; in Settings → Tuti AI → Answers): a new message in Messages starts
  a conversation the docs' AI answers first, in the thread, with its sources and thumbs, and
  follow-ups too. **Ask a person** under its answers hands the conversation to your team, with a
  short summary for you. Only where your server has Tuti AI and you've published articles. It reads
  the images people attach (up to 4, scaled down; on a model that can't, it hands over to your
  team); a message with any other file goes to your team. When it hands a conversation to your team, it
  says so in the thread ("I've passed this to our team", or that your team is away, outside office hours), unless a
  workflow's set reply for "Before handover" already did. Turned off, every new message goes to your team.
- **Quick links**: up to 5 links (a label and an `https://` address) on the panel's Home,
  such as your status page or docs. They open in a new tab.

The preview beside these settings shows them as you change them, before you save.

The script reads these once per page view; changes show up within a minute. The same
settings are in the API as `widget.get` and `widget.update` (`/api/v1/widget`).

## Display

`data-display` on the script tag (or `display` in `TutiSettings`) says how the widget shows:

| Value | What visitors see |
| --- | --- |
| `launcher` (default) | The button, which opens the panel above it. On screens up to 640px wide the panel takes the whole screen, over the button, and its Close button (in its header) closes it. |
| `sidebar` | The button, which opens the panel as a full-height drawer on its side (right, or left with a bottom-left button). On screens up to 640px wide the rest of the page is dimmed, and tapping it closes the drawer. |
| `inline` | No button: the panel shows in your page, where you put it (see below). |

The floating panel grows out of the button's corner as it opens and shrinks back as it closes (on a
phone's screen it slides up); a sidebar slides in from its edge. While the panel covers a phone's screen,
the rest of your page is made `inert` (out of reach for Tab and screen readers, as under any full-screen
dialog); the loader removes the `inert` it added when the panel closes or the screen widens, and elements
already inert when it covers the page stay inert. With a modal of yours open (help opened from inside it), your page is left as it is and help opens as a card, your modal still in sight; a modal your page opens while the panel covers it closes the panel. Visitors whose device asks for reduced motion get it without the motion.

```html
<!-- Launcher (the default) -->
<script src="https://tuti.so/api/widget.js" data-project="acme" async></script>

<!-- Sidebar -->
<script src="https://tuti.so/api/widget.js" data-project="acme" data-display="sidebar" async></script>

<!-- Inline -->
<div data-tuti-inline></div>
<script src="https://tuti.so/api/widget.js" data-project="acme" data-display="inline" async></script>
```

or before the script loads:

```html
<script>window.TutiSettings = { display: "sidebar" };</script>
```

The attribute wins over `TutiSettings`. In every mode, `Tuti.open()` and article links open
the panel (in `inline` mode, the floating one, as with `data-hide-launcher`).

### Inline

Every element with `data-tuti-inline` gets its own panel, in any display mode, so a page can
have a launcher and an inline panel, or several inline ones (say Feedback on one side and
Updates on the other). The attribute's value picks its tab: `home`, `messages`, `docs`,
`feedback` or `whats-new` (`docs` is the panel's Help tab, `whats-new` its Updates tab); empty (`<div data-tuti-inline>`) is Home, and so is an unknown one,
with an error in the browser console. The panel fills the element's width and height, and is at least 500px tall; give the
element a height to make it taller. It has no close button, since there's nothing to close.
Elements added to the page later (single-page apps) get their panel when they appear.

```html
<section style="height: 700px">
  <div data-tuti-inline="whats-new" style="height: 100%"></div>
</section>
```

## Light or dark

The widget takes your portal's default theme (Settings → Branding): light, dark, or, by default,
each visitor's own setting. The panel's accent colour is the portal's too, and so is the button's, unless you give it one of its
own (Settings → Widget) or the accent wouldn't stand out on both light and dark pages (then it's Tuti's
green). If your site has one look, pick the widget's with `data-theme` on the script tag
(or `theme` in `TutiSettings`): `light`, `dark`, or `auto` (the default, the portal's default theme).
The panel and inline panels take it, on every page the panel opens, and so does a Tuti green button
(a button in your colour or the accent is the same in both).

```html
<script src="https://tuti.so/api/widget.js" data-project="acme" data-theme="dark" async></script>
```

If your site switches between light and dark without reloading, tell the widget with
`Tuti.setTheme("light")`, `"dark"` or `"auto"`: open panels change at once, and so does a Tuti green button.

## Language

The panel is in your visitor's language when your portal serves it (Settings → Languages, live): its own words, and
your articles, changelog and Tuti AI's answers where they're translated. Say which language with `data-locale` on the script
tag (or `locale` in `TutiSettings`), a language tag such as `de` or `pt-BR`; a region's tag (`de-AT`) is its
language's. Without one, the `locale` in the sign-in token of a user you sign in with `identify` picks it
([sso.md](sso.md#in-the-widget)), and this browser remembers it for their next visit; without that either, the
browser's languages, the first your portal serves. One it doesn't serve, or
your portal's default language, opens the panel at its usual address.

```html
<script src="https://tuti.so/api/widget.js" data-project="acme" data-locale="de" async></script>
```

The attribute wins over `TutiSettings`. On your portal, the panel is in the page's language.

## Your own button

To leave out Tuti's button and open the panel from your own, add `data-hide-launcher`:

```html
<script src="https://tuti.so/api/widget.js" data-project="acme" data-hide-launcher async></script>
<button onclick="Tuti.open()">Feedback</button>
```

or set `hideLauncher` before the script loads:

```html
<script>window.TutiSettings = { hideLauncher: true };</script>
```

## Contextual help

Any element with `data-tuti-article` opens the panel at that article when clicked,
including elements added to the page later (single-page apps):

```html
<a href="https://acme.tuti.so/help/exporting-your-data" data-tuti-article="a_7k2m9x4p">How do exports work?</a>
```

The value is the article's ID: copy it, or the whole snippet, from the article's
Settings (Embed). An ID never changes, so the link keeps working when the article is
renamed or gets a new address. Its URL name (the end of its `/help/…` address) works
too, as do the ones it had before, but a later article could take an old one. With an `href`,
the link still works where the script isn't loaded; with the script, it opens the
panel instead of leaving the page.

An API reference's operation opens the same way, by its address after `/help/`:
`data-tuti-article="acme-api/list-posts"`.

## JavaScript

`window.Tuti` is there once the script has run:

| Call | What it does |
| --- | --- |
| `Tuti.open()` | Opens the panel where it was (Home the first time). |
| `Tuti.open({ tab })` | Opens it at a tab: `"home"`, `"messages"`, `"docs"` (Help), `"feedback"` or `"whats-new"` (Updates). |
| `Tuti.open({ article: "<id>" })` | Opens it at an article from your docs, by its ID (`a_…`, in the article's Settings) or its URL name; or at an API reference's operation, as `"<reference>/<operation>"` (its address after `/help/`). |
| `Tuti.open({ ask: "<question>" })` | Where the server has Tuti AI on: opens it with the AI assistant answering the question (up to 300 characters; over Home the first time), following on from the visitor's conversation so far. `ask: true` opens the assistant as it was. The assistant takes the panel: its Back returns to the tab under it, its Close closes the widget. Your portal's Ask AI uses this. |
| `Tuti.close()` | Closes it (as do Escape and the panel's close button). Inline panels stay. |
| `Tuti.setTheme(theme)` | `"light"`, `"dark"` or `"auto"` (your portal's default theme): every panel changes now, and the button unless it has its own colour (see [Light or dark](#light-or-dark)). |
| `Tuti.identify(getToken)` | Signs your users in with SSO: see [sso.md](sso.md#in-the-widget). |
| `Tuti.unseen()` | `true` when there's an announced changelog entry (from the last 30 days) this visitor hasn't seen in Updates, or, with Messages on, a reply from your team they haven't seen in Messages. Parts you turned off on Home (Settings → Widget) count too. |
| `Tuti.on("unseen", callback)` | Calls `callback(unseen)` once the status is known and whenever it changes, e.g. to put a dot on your own button. |

```js
Tuti.on("unseen", (unseen) => {
  document.querySelector("#whats-new-dot").hidden = !unseen;
});
```

Tuti's own button shows the same status as a dot, leaving out parts you turned off. What a browser has seen is kept in
your site's `localStorage` (`tuti:seen:<project>`). For users you sign in with
`identify`, it's also kept per user, so seeing it on one device clears it on the others
(the later of the two counts; see [sso.md](sso.md#in-the-widget)). Signed in on your
portal, the Changelog tab says "New" until they've looked. On a private portal, only users you sign in
with `identify` who may read it hear of an announcement; nobody else's button shows the dot. An entry for some reader
groups only works the same way on a public portal: users you sign in with `identify` who are in one of its groups get
the dot for it, and everyone else's button shows only the announcements for everyone.

With **Announcement popup** on (Settings → Changelog; on unless a project turns it off), a new announcement also shows as a small card
above Tuti's button: its cover, title, two lines, its reactions (👍 ❤️ 🎉, with everyone's counts) and Read more, which
opens it in the panel and marks it seen. Users you sign in with `identify` can react from the card (it stays, and isn't
marked seen); everyone else sees the counts. On the portal's own pages the card has no reactions: readers react on the
entry's page. It shows only for an
announcement published since this browser last loaded a page with the widget (`tuti:visit:<project>`), still unseen
by the rule above, so a first visit or an announcement someone has ignored for a while gets just the dot. Closing it
keeps it away for that entry in this browser (`tuti:popup:<project>`) and leaves the dot until Updates is opened.
With `hideLauncher` it shows in the launcher's corner (not on your portal with **Show on your portal** off). It isn't shown with the sidebar or inline display, nor while the panel is open. For users you sign in
with `identify`, the card is the newest announcement they may read: on a private portal, or for their reader groups,
everyone else gets no card for it. When `identify` switches to someone else, the card waits for theirs.

Before the script loads, `window.TutiSettings` takes `identify`, `hideLauncher`, `display`, `theme` and `locale`.

## Messages

With Settings → Widget → Tabs → Messages on (its one switch for chat), the panel has a Messages tab where
the people you sign in with `identify` (or on your portal) write to your team and read
its replies; your team answers them from the Inbox in Tuti. It shows their conversations, newest
first, each with who last answered, its latest message's first line and whether your team has
replied (or closed it), and a New message button; a new message's screen shows your team's faces
and when they usually reply. An open conversation fills the panel, as a post or an article does: Back to the list,
"Messages" and Close at its top in place of the tab's header, and no tabs under it. The tab checks for replies
every 10 seconds while it's open, and Tuti's button shows a dot (and `Tuti.unseen()` is
`true`) while a reply is waiting for them (for people you sign in). People who aren't
signed in leave their email to write; the panel keeps a token for 30 days in its own
storage (per site, out of your page's reach) so they see their conversations when they come
back, and drops it when your page signs someone in. Their address isn't verified, and it's
never linked to one of your users: the team only sees that it may be them.
