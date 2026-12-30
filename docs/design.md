# Design system

Tuti's look ("Parrot") and the rules for building screens. See every pattern
live, in light and dark, at **`/app/design`** (dev only, e.g. https://dev.tuti.so/app/design).
Check new UI there and at phone width (390px) before shipping it. That page is in the base palette (the green one portals
and the widget build on); the signed-in app's own colours (Colour tokens → The app's own look) are on its panes page,
`/app/design/panes`.

## Brand

*Tuti* is Persian for parrot. The brand is friendly and a bit playful, never
cute at the expense of clarity.

- **Colour:** leafy green primary, a beak-orange highlight, warm paper
  neutrals. Dark mode uses a brighter green with dark text on it (the public portal's dark is neutral, see Layout →
  Portals).
  Emails sent on a project's behalf (to its customers and readers) are the team's: its portal's header at the top, centred over the card (Tuti's own emails keep their mark on the left): its
  uploaded logo (32px tall, at most 160px wide) with the logo's text beside it, or without a logo a square in its accent
  with the name's first letter beside the text or name (Outlook for Windows, which can't show the logo's WebP, gets the
  square and the text or name too), and its accent for buttons and links, as its portal does (too faint: the same darker shade
  of it as the portal's light mode, or the text colour for a grey; links get that shade wherever the colour is too faint
  for text, 4.5:1), on a neutral page in a system sans (Inter where it's installed). Tuti's credit is in the footer: the
  portal's "Powered by tuti" pill, its mark grey, under the reason for the email, hidden under the portal's rule.
  Emails from Tuti to a team have the home page's look (`tutiColors`): the lime parrot and the ink wordmark at the top,
  with the part of Tuti they're from (Inbox, Verify, Billing, Code changes) muted beside it, on the paper page; the
  card outlined in ink over a hard ink shadow (drawn as table cells, `HardShadow`, since Gmail and others drop CSS shadows); the main button lime
  edged in ink, a second one a quiet fill; the line over the title and links in ink, links underlined since they're the
  text's colour; what says a state (a diff's lines, a warning) in its own colour. No web font: the home page's Roboto
  where it's installed. They always end with the pill in Tuti's colours. The lockup's pictures carry a thin halo in the
  colour they sit on, so the ink reads where a dark mode darkens the page. Both: a white card with 16px corners (a
  project's with a soft shadow), the reason under it.
  In the card (`packages/email`): a heading (`Title`), over it a line in the accent saying what the email is about
  (`Eyebrow`; none on sign-in links and passwords, whose heading says it), then the body. A support reply is the
  exception: the team's messages only, no eyebrow or heading, as it reads as the conversation itself. A post is
  its card (`PostCard`: the votes in a box, its board over its title, its status as the portal's pill, in the portal's
  hues); someone's message is their initial in their avatar colour, their name, "<Project> team" tinted in the accent
  for the team's, and the text in a soft rounded fill (`Message`); asides are soft rounded notes (`Note`). Layout is
  tables and inline styles (no flexbox or grid), so it holds in Gmail, Outlook and Apple Mail.
- **Type:** Figtree for text, Bricolage Grotesque for headings (`h1`–`h3` and
  `font-heading` pick it up automatically) in the app, STIX Two Text (`font-serif`) for Settings' titles (its menu's and its pages', Account's too); Inter for both on the public portal, unless the project picks
  its own (Settings → Branding; see Layout → Portals). Every font is a file: these and the symbols font in
  `packages/ui/src/fonts` (`text-fonts.ts`, the app's and the marketing site's text and headings; `base-fonts.ts`, the rest, portals' too), the portals' 16 in `apps/web/src/fonts`
  (`node scripts/fetch-fonts.mjs` fetches
  them, with their licences), loaded with `next/font/local`: builds never
  download fonts. A symbol none of them has, nor their fallback (the device's Arial, which
  has the common arrows and math signs), comes from a cut-down Noto Sans Math after them
  ("⋯", ✓; `--font-symbols`, also `next/font/local`), never an empty box.
- **Mark:** the parrot (`TutiMark`, `TutiLogo` in `packages/ui/src/tuti-logo.tsx`;
  favicon `app/icon.svg`, in each app). The current drawing is a placeholder until we have
  a proper illustration.
- **The home page's own look** (`apps/marketing/src/app/(home)`, tuti.so's `/`): the first page of a newer brand, which
  the rest follows later. Lime (`#d7ff49`) as a fill with ink (`#1c2119`) on it, never as text; an olive-dark band
  (`#212b1d`) for the solution, the features and the footer; a pale green-grey paper (`#f6f8f2`). Roboto for text and
  headlines, Libre Baskerville's italic for one accent phrase in a headline, Urbanist's black for the word "tuti" (files
  in `(home)/fonts`, cut down to what the page draws, `next/font/local`). The same parrot in lime with an ink outline,
  which is also the site's tab icon (`app/icon.svg`; `public/favicon.ico` for browsers that don't draw an SVG one,
  which no page names, so they ask for it). Its pictures are drawn in HTML and CSS as the products they
  show (a pull request as GitHub shows one, an article as a Tuti help center does), all of one made-up example. The
  page has its own document and styles (`home.css`), so nothing here reaches the other pages. The site's other pages
  have this look too: their header and footer, the text pages and the pieces they share (`(site)/site.css`, the same
  colours and sizes, written again since `home.css` is the home page's alone), the pricing page (`pricing.css`) and
  the feature pages (`features.css`; their pictures of the product stay as `landing.css` draws them, in the
  product's own colours and font). Their accent italic is a wider cut of the font, with capitals
  (`(site)/fonts.ts`), since their accent phrases have them. `/old`
  (the earlier home page, with the frame and tab icon it had, `(old)/`) keeps the green brand
  above, as emails sent on a project's behalf do where it has no accent; the signed-in app has the home page's palette on its own tokens (Colour tokens → The app's own look). The app's pages for the signed out (sign up, sign in, password reset, invitations) have the home page's look
  too, light and dark (dark is its olive band: an olive page, the card a step darker), since a visitor reaches them
  from it: `apps/web`'s `(account-pages)/account-look.css` sets the app's tokens again for those pages alone.
- **Corners:** `--radius` 0.5rem → controls (buttons, inputs, selects) 8px (`rounded-lg`), cards and tiles
  ~11px (`rounded-xl`), pills fully round. A search field in a pane's header (`PaneHeader`'s actions, Feedback's)
  is a pill like the filter pills and round icon buttons beside it (32px tall, `rounded-full`). On the public portal `--radius` is 0.625rem: controls 10px,
  cards 14px, through the same `rounded-lg` and `rounded-xl`. The portal board search variant below uses the larger corners.
  A workspace's panes, the large surfaces that sit on the page's canvas side by side (the Inbox's list, conversation
  and details; the composer card; Docs' tree, page and article tools), are a step larger, `rounded-2xl` (~14px), so they read as panes, not as cards inside one.
- **Controls:** 36px tall (`h-9`: `Button`, `Input`, `SelectTrigger`), 32px in dense rows (`size="sm"`); an icon button
  inside a field or on a thumbnail 28px (`size="icon-xs"`: the widget's comment box's send arrow, an attachment's remove).
  Fields (`Input`, `Textarea`, `SelectTrigger`) sit on the card's colour in light (white) and on the
  page's in dark (a step below the card), with the `input` border, their placeholder lighter than a value; a textarea grows with its text and has no resize grip (the spam filter's Test a message stops its Message box at `min(10rem, 25dvh)` and scrolls inside, so Test stays in view). A card's footer (`CardFooter`) is a
  line above its buttons, never a grey band. The primary
  button is flat: one fill, its border the same colour, a soft shadow; no bevel or edge.
- **Portal board search:** a filled field (`BoardSearch`) with its search icon inside on the left and the page's fill in
  light and dark (`bg-background`): in a board's (and Feedback's) header row 240px wide and 36px high with 10px corners;
  on phones in a popover under the round search button, 40px high with 14px corners (`rounded-xl`). Text is 16px below
  768px to avoid iOS focus zoom, 15px from 768px (`text-base md:text-[0.9375rem]`).
- **Surfaces:** a ladder: the sidebar (a step darker than the page in light), the page (`background`, a soft
  cream), cards on it (`card`: white in light, a step lighter than the page in dark)
  with a `border` ring and a soft shadow (`Card`, `StatStrip`), never a card without its edge.

## Tokens

All colours are CSS variables in `packages/ui/src/globals.css` (`:root`/`.light`
and `.dark`), used through Tailwind (`bg-primary`, `text-muted-foreground`, …).
Never hard-code a colour in a component; add a token if one is missing.

**The app's own look.** The signed-in app sets the same tokens again to the home page's palette, wherever its
sidebar's shell is (`:root:has([data-slot="sidebar-wrapper"])` in `globals.css`, so its dialogs and menus too; the panes
gallery's panels take it by `data-app-look`): a pale
green-grey paper (`#f6f8f2`), white cards, and near-black ink (`#1c2119`) for text and for `primary` (the main button,
a switch that's on, the project's square, links that need emphasis: underlined at rest in light, where the ink is the
text's own). Dark is the olive band: an ink page, olive cards
(`#212b1d`), and lime (`#d7ff49`) as `primary` with ink on it. In light, lime only marks, and is never text or a line
on paper: `beak` (the count where people wait, ink numerals on it) and the `unread` dot; hovers, open menus and the
open view stay neutral. `soft` is a pale lime tint with ink text. What says something by its colour keeps it:
statuses, kinds, `destructive`, the amber `highlight` (pending, unpublished, an internal note) and people's initials.
Settings' `accent-label` is the text's colour there (`--label-accent`), in both modes. A main button that can't be
pressed is a faded neutral pill there (`muted` with `muted-foreground` text at 60%, flat): ink or lime at half strength
still reads as a button to press. The portals, the widget, the
account pages and the marketing site have no shell, so they keep their own colours, and "green" below means the
base palette's. `colours.test.ts` runs its contrast rules on both palettes. The mobile app (`apps/mobile`, `src/lib/theme.ts`)
has the same look as hex, light and dark. Its icon is the lime parrot with a white beak on ink, the opening screen
the parrot on paper (on ink in dark), and the notification icon's tint ink; they are part of the store build
(`app.config.ts`) and change with a store release.

| Token | Use for |
| --- | --- |
| `primary` | The one main action on a screen, votes you've cast, active tab, links that need emphasis; the fill of the team's chat bubbles in the Inbox (with `primary-foreground` text at full strength); a changelog draft's Status pill in its editor's sidebar (a label, not a button: Publish stays the one filled button) |
| `soft` / `soft-foreground` | Quiet green emphasis (on the portal and the widget, the project's accent: Layout → Portals → Accent) |
| `highlight` / `highlight-foreground` | Things that need the team's attention ("Possible duplicate") |
| `beak` / `beak-foreground` | The highlight at full strength, filled: a count where people wait on the team (the sidebar's Inbox count); in the app, lime with ink numerals |
| `unread` | A dot on what's new to the reader (the widget's Messages and What's new), and beside a number people wait behind (`StatStrip`'s `attention`: ringed in the text's colour in light, as the app's lime is too faint on a card alone) |
| `muted-foreground` | Secondary text, meta lines, placeholders: 4.5:1 or more on the page, a card, the sidebar and a muted fill, in light and dark (`colours.test.ts`) |
| `border`, `input` | A card's or divider's edge (1.25:1 on the page), an input's (1.5:1) |
| `divider`, `card-edge` | A hairline between rows, a card's ring: `border` in the app; on the portal lighter, and no card ring in light (Layout → Portals → Surfaces) |
| `secondary-hover` | A secondary (grey) button's hover and open state on the portal: the grey a step toward the text |
| `secondary`, `accent` | Neutral fills and hover backgrounds |
| `destructive` | Delete, remove, errors; the spam filter's Test a message result "Spam detected" (its "Goes to Inbox" `primary`) |
| `destructive-foreground` | Text on the destructive tint (a destructive badge or button), dark enough for 4.5:1 at small sizes; a tint under it stays light enough to keep that (a destructive button hovers at 15% in light mode, 25% in dark, also on a dialog's muted footer) |
| `series-1`, `series-2` | Reporting's charts (`DailyChart`): the first series (what went well) the brand's green, the second (what needs the team) orange, a lightness step (≥0.15) apart so colour-blind readers tell them apart (`colours.test.ts`), checked against the card in light and dark; a period still under way (today, the month so far) a dashed outline in its colour around a light fill of it, said "so far". Never a status's colour |

Post statuses in the app (`PostStatusBadge`, `STATUS_STYLES` the one map of their look; the public portal's own hues and
`StatusLabel`/`StatusPill` are under Layout → Portals): one
tinted pill, sentence case, its colour dot inside it, the text the foreground's, the
fill a light tint of the status's colour (`status-*` tokens, `StatusDot`), a colour of
its own so a list of mixed statuses can be scanned: Open grey, Under review amber,
Planned violet, In progress blue, Completed green, Closed light grey. Orange (the
highlight) is kept for what needs the team; no status uses it. Any other
state shown as a pill (a conversation's, a check's) follows the same shape: a tint, a
dot, sentence case; never solid fills (the one exception: a changelog draft's Status pill in its editor's sidebar, below), never spaced capitals. Where the place already
says the status (a roadmap column, "Recently shipped"), its cards don't repeat
the badge.

Changelog tags (`TagBadge`, `TAG_VARIANTS` the one map): Breaking in the
destructive colour (its text `destructive-foreground`), the rest neutral, the same in the widget and
in the team's list, and on the portal's own changelog pages (there a little bigger); the editor's chips are all neutral.
States that aren't a status (the running draft's "Collecting pull requests")
are neutral (outline), never a status's colour. The exception is the changelog entry editor's sidebar: there a draft's
Status pill, collecting or not, is filled in `primary` (no dot), and a published one's is neutral. It's the only pill
there, with no post statuses beside it to be mistaken for Completed, and it marks what Publish will change.

People (`Avatar`; on the public portal one neutral style, `PortalAvatar`): their photo, or else their initials in white on one of the
muted `avatar-*` colours (low chroma, so a list of faces isn't a rainbow beside the green), picked by the first letter (`AvatarFallback`), so a person has
the same colour everywhere; never grey initials. Faces in a row (voters) sit in a
ring of the page's colour and overlap by no more than the ring, so no letter is
cut. A team member uploads their photo on Account → Profile.

Code changes' posts and articles: a badge for what their updates do (`TargetBadge`,
`kind-*` tokens), a status pill (sentence case, its text in its colour on a light tint
of it, 4.5:1) at the end of the row, so a list
can be skimmed: Completing green and In progress blue (the statuses they
move a post to), Updated amber, New green. Under Reviewed the badge says what became of it, in the past
tense: Completed green, In progress blue, Published amber, Drafted green, Linked, Dismissed and Undone grey; under
the title, who decided it and when ("Approved by Olive · 2h", "Published by Tuti AI · 3h"). Its page opens on the
same (`Outcome`, "What happened"): the outcome, who and when, what went out (how many people completing it emailed,
the team's comment) or why it was dismissed, then Undo while it can be put back and Open the post or article; a
published article's Changes keep what its edits changed.
While a post's update waits, its review shows what's needed to decide: "What they asked" (a group label; the
description's first lines quoted, the voters' faces with the first names and how many more, its Inbox conversations
linked), and, under the status card in the highlight colour, the same pull request's other updates still waiting ("Also
from PR #221: Change the theme", and when completing the post emails people and the other is an article edit or a new
article, "Publish it first."); an article's chip popover names them too.
Completing a post takes an optional comment of the team's ("Add a comment to the email (optional)"), sent with the
completion email and posted on the post. A pull request is a chip
(`PullRequestChip`): GitHub's mark and "PR #130" in a pill, nothing beside it on a
review (its activity page adds its author's GitHub avatar, login and "merged 1 month
ago"); hovering or clicking it shows its title, who merged it when, a link to it on
GitHub and one to its activity page. A Verify run's fix has a chip of its own in the
same place (`VerifyChip`): a shield and "Verify" in the pill, its popover saying the
commit it checked and when, with a link to the article's Verify panel. A review shows
three chips, then "+N more" (a button, `aria-expanded`), which shows the rest with a
short fade (none with reduced motion); its dot says when one it hides is out of date.
Chips are on a post's or article's review and a pull request's activity page, not in
Code changes' list.
A pull request's row in Activity keeps a chip per kind of what waits ("1 post to
complete", "2 articles to update": nothing in them has gone out yet; the same
tokens, as text on a 15% fill). How sure Tuti AI is stays in the data and decides
what's ticked as a review opens; the app doesn't show it.
Code changes' list is a tree, as a pull request's activity page shows what it touched:
Feedback (its icon) → each board → its posts, Help center (a stack) → each collection
(its own icon, else a folder) → its articles (a page), an article in no collection right
under Help center; lines join each row to its parent. Boards and collections come in the
order of their first post or article: under To review the most reached first (each one's
too), under Reviewed the latest decided first. From laptop width up To review opens its first
beside it, and a tab picked opens its own first row (never another tab's; none while it has none: it says what its
rows open), and once one is reviewed, the next row down opens. A row is the list's whole width,
highlighted while it's open beside it, and keeps each post or article to a line or two,
to skim many: its title cut to one (in full on hover, and on its page), its badge at
the end, then when it goes out by itself, if it does (or who stopped it). Each is reviewed on its page:
the list picks none to approve at once.

## Type scale

| Role | Classes |
| --- | --- |
| Page title | A portal page's `h1` (`PortalPageHeader`'s: heading font, 650, tracked -0.022em, 36px from 640px up, 28px under); in the app a pane header's title (Panes) |
| Section / card title | `CardTitle` (18px, semibold, Figtree: the heading font is for page titles and big numbers; 16px on a small card) or `h2` |
| Body | default (`text-base`) or `text-sm` in dense UI |
| Secondary | `text-sm text-muted-foreground` |
| Meta | `text-xs text-muted-foreground` in rows, parts joined with ` · `; under a post's title in its pane `text-sm` |
| Group label | `group-label` (a utility in `globals.css`: 12px semibold capitals, tracked 0.06em, muted; capitals read a size up): the heading of a group inside a list or card (a pull request's activity page's Help center and Feedback). Quieter than the items under it, never in a colour. A section pane's groups (Panes) are sentence case instead |
| Settings label | `accent-label` (`globals.css`: 11px bold capitals in the text font, tracked 0.1em, in the accent; in the app, the text's colour): Settings' group labels, in its menu, over a page's title, and as its cards' titles (Settings rows; Account's cards too) inside its sheet (`settings-card-title`; a card used elsewhere keeps a 16px semibold title). The redesign's, and the one exception to "never in a colour": capitals read a size up |

| Tree level | `text-sm text-muted-foreground` after its icon, sentence case: a tree's sections and their groups (Code changes' list: Feedback, Help center, a board, a collection) |

A mock's pixels map to these, never to an arbitrary value: 13px `text-xs`, 15px `text-sm`, 16px `text-base`; corners in the app 8px
`rounded-lg`, 11px `rounded-xl`, 14px `rounded-2xl`, on the public portal 10px `rounded-lg`, 14px `rounded-xl` (never `rounded-md`); spacing in Tailwind's steps (10px is `2.5`); colours only
from the tokens. `text-[0.8125rem]` in older code is `text-xs`: don't copy it. A bracketed size needs a reason no token meets. Buttons,
selects, links and chips are the app's components, restyled by their variants, not drawn by hand.

`text-sm` is 15px and `text-xs` 13px here (`globals.css` raises Tailwind's 14px and 12px: Figtree reads small).

Rich text (what people write in the editor: articles, changelog entries, posts, comments) has two styles, nothing in
between. **Reading** is a help article's on the portal (Layout → Portals → Docs: `rich-text article-text gap-4
break-words text-reading`, 16px on 28px lines in the reading grey), for articles, changelog entries and posts.
**Compact** is the same treatment at 14px, for comments, the widget and the app's small previews. A new rich-text surface
takes one of them, never sizes of its own.

The compact style is `rich-text compact-text break-words` (`globals.css`): 14px on 22px lines in the reading grey, 10px
between blocks, bold and headings in full ink at 600 (a heading 15px, a sub-heading the text's 14px, a little room above),
list items 4px apart, inline code as the article's chips, a callout a soft grey fill. Every comment is in it (the
portal's, the widget's and the app's, a post's and a changelog entry's: `CommentList`), and so are an article and an API
operation's description in the widget's panel, and the comment box writes in it
(the widget's docked one too), except at 16px on a touch screen, where iOS zooms in on a smaller field. The widget's
post is in it, and its new-post form writes the details in it (16px on a touch screen too).
The app's small previews are in it too: a post's text on its page (at most 65ch wide) and in Feedback's pane beside the
list, and the help center's newest version beside the article's editor. Article diffs (`ArticleDiff`: a version against the current one, unpublished changes)
keep the base `rich-text` at the block's `text-sm`: their red, green and muted text says what changed, which the reading
grey would cover.

## Layout

- **Admin app** (`/app`): every signed-in page lives in the sidebar shell
  (`app/app/(workspace)/layout.tsx`, `components/app-shell.tsx`); the pages for the signed out and the
  operator's links (`/app/auth/*`, `/app/license`, `/app/admin/*`) sit outside it, under Tuti's logo
  over a centred `<main>` (`app/app/(account-pages)/layout.tsx`). Every shell page is made of panes (Panes, under
  Components): they take the shell's whole width. Feedback's are its menu, its list and, beside
  them, a post the list opened; the list keeps its place whether or not a post is open, so the clicked row stays put.
  From tablet width up there is no separate app header: the page starts at the top of the shell, each pane's
  `PaneHeader` (a post's way back, its newer and older post and its actions) at the top of its pane, the pane
  scrolling under it. An article's back link and draft state share one compact block beside its actions,
  with a lower divider; the toolbar and text share a reading column, at the portal's width. The sidebar's visible "Toggle Sidebar"
  button sits beside the project switcher when expanded and at the top of the icon rail when collapsed. The edge rail
  and Ctrl/⌘B shortcut also toggle it, with a visible keyboard focus indicator. The shortcut leaves typing
  and shortcuts already handled by an editor alone. On phones a compact sticky row keeps the menu and project/section path, the page's title
  once its heading scrolls away, and `PageActions` at its right end. An editor's primary actions (`PageActions`' `pinned`) stay
  at the bottom on phones. Pane heights and sticky menus use the full window on wider screens.
  A page of three panes (the sidebar, a column of its own, the page: Settings (Panes),
  Reporting, every Docs page with the docs' tree, Code changes, the Inbox) takes the whole
  width. The app sidebar starts collapsed to the same icon rail on every page. Only its toggle, Ctrl/⌘+B,
  or App navigation in the Docs sheet can open it. The toggle and shortcut also collapse it, as does the Inbox's Show details
  when folding makes room for the details beside the conversation; that choice stays
  across navigation, screen widths and reloads (the existing `sidebar_state`
  cookie, kept for seven days). Phones keep their off-canvas sheet, which closes on navigation.
  Inset thresholds translated from viewport breakpoints subtract the 3rem rail: 64rem becomes 61rem,
  and 80rem becomes 77rem, preserving the layout at the default rail width.
  The docs' tree folds independently, when the sidebar inset has at least 61rem, on its own button at its top ("Hide the help
  center tree"; a rail with "Show the help center tree" in its place), remembered per browser on every Docs page (`DocsTreeFold`:
  `data-docs-tree-folded` on `<html>`, set before the page shows by the app layout's script). A pane's column is
  the page's height with a border beside it (`data-slot="pane-layout"`).
  The Inbox is panes (`PaneLayout`, under Panes): its views in a section pane titled "Inbox" (Needs reply, Mine,
  Unassigned, Waiting on user, With AI, Likely automated, Snoozed, Closed, Spam, each with its count; on phones the list header's menu), the
  list and the open conversation side by side when the room beside the section pane has 52.5rem, each scrolling on
  its own (the page itself doesn't; `InboxPanes`). The list's pane header is its view and count, with the list's search
  (`PaneSearch`, "Search conversations") a row of its own under them, the pane's whole width: the list is too narrow
  for a field to type a name or an address in beside its title. It's the header's only search (no button for ⌘K there:
  two searches side by side read as one; ⌘K is the sidebar's and the key's). A search (on Enter, `?q=`) lists what
  it finds in every view but Spam, as `conversations.list`'s `q` does, the latest message first, under the title
  "Results" and their count, with no view marked current; a row shows the message that has the text instead of the
  latest (around the text, which is marked; "Note:" before a note's), "Closed" on a closed one and "With AI" on one the AI has. An open
  conversation stays open beside the results; matches past the plan's history are said above the results, as Closed says its own; "Clear search" (where nothing matched) and an emptied field go back to the view. The conversation's
  is its subject (no way back: the list is beside it), with Close, More actions and the details toggle. With less room, the list or the
  conversation ("Inbox ›" before its subject; "‹ Inbox" on phones, its subject on a line of its own under the header).
  Opening the app sidebar can switch to this single-pane layout without changing the sidebar preference. A row reads in three
  lines: who and their companies (comma-separated) on one (cut short, in full on hover) with,
  at the right, the assignee's face (their name on hover, and in the row's name to the ear) and its age, short ("4m": how long they've waited, or since
  the latest message); the subject and the latest message's first line on separate lines, cut
  short, after a small "Needs reply" (the highlight colour) when it needs one (not in the Needs
  reply view, where every row would say it; in Snoozed, when it's back first) and a small "Priority" (an `outline`
  badge, the same size, and in the row's name to the ear) on one marked priority, in every view. With AI lists what the AI
  has (not closed or spam), which is in none of the team's views or counts and never says "Needs reply". Its number is in the conversation, and read out
  with the row. Unread customer messages make the name and subject bold for each teammate; opening the
  conversation makes them normal-weight in a softer foreground, with a muted preview. Team replies and notes
  never make it unread. Only customer messages after deployment or the teammate joining start unread;
  opening acknowledges the latest customer message shown, using its timestamp, only while the page is visible and focused. Needs reply is independent of whether it has been read.
  Every view lists the latest message first, Needs reply too. A conversation keeps
  its own address (`/inbox/<number>`), the list beside it where it was, its row
  marked; J and K open the next and the previous one. Until one opens, the pane
  beside the list, titled "Overview", has the Inbox's numbers at its top (`StatStrip`, one card): Needs reply
  and the longest wait (the view's count, opening it; with the `unread` dot beside it when above 0), the
  first reply over the last 30 days (short, as "< 1 h" or "2 h"; the widget's, "—" with "Not enough yet" below before five answers) and
  new this week (those two without sample content); an empty Inbox says under them that new ones show up here,
  rather than in the list's empty state too. The list's foot has only the J and K keys, and only beside that pane.
  Empty views say what's empty and nothing else in With AI and Spam ("Nothing's with the AI", "No spam"). On phones the list is alone.
  A conversation opens at its newest message, its reply box at
  the bottom of the screen as the messages scroll under it, however many there are.
  Its list, conversation and details are white panes on the shell's canvas, 8px apart.
  Rows put who, the subject and the latest message on separate lines. Messages are plain text plus attachments (their "- " and "1. " lines shown as lists, markers in the text's colour),
  in chat bubbles as in a messaging app: as wide as their text, up to 72% of the conversation and at most 30rem, so a line stays readable on a wide screen (82% on phones), the team's
  in primary with primary's text colour and the customer's in `inbox-customer`; messages from one sender within five minutes,
  their name, channel icon and email status the same, are a run with one avatar and that line once, under the last. Internal notes
  are centred with the highlight tint. The composer is one card: Reply and Internal note (as a post's) are underline tabs across its top, its text
  field has no border or ring of its own (the card takes the focus ring while it's written in), and on Internal note the whole card
  takes the note's tint.
  A conversation the AI has says so first on its meta line: "With AI" with the view's icon, a neutral pill (`secondary`), in
  place of "Needs reply" (the details' Status reads "Open" there, its dot neutral: the attention colour is for what waits on
  the team); one marked priority has the list's "Priority" badge after it. Where the composer goes, a card of its shape says
  "The AI has this conversation." with Take over, the page's primary, at its end (under the sentence where they don't fit): no Reply or
  Note until it's taken over, then the composer with the cursor in it. Mark priority and Remove priority are in More actions.
  A conversation in Spam says why on a line of its own under its meta line, with Not spam beside it (the reason wraps; a long "…and unblock <address>" goes under it):
  "Marked as spam: you blocked this address", one line per reason (`SPAM_REASONS`; a phrase's names it: "it has your
  phrase “facebook admin”"), "a teammate marked it" for a mark.
  Not spam's toast says what stays in the way (a blocked address or domain and who can change it, the hourly limit);
  where an owner's or admin's takes a blocked address off the list, the button says so first ("Not spam, and unblock
  <address>"). More actions has one Report spam, red, under a line. For owners and admins with something to block (the
  sender's address proven; for the domain, it isn't free mail) it's "Report spam…", opening a dialog with "Block sender"
  (ticked, the address under it, muted) and "Block domain" (the organisational domain under it); both ticked blocks the
  domain alone. Otherwise it reports at once. For an owner or admin, Not spam undoes the block ("Not spam, and unblock
  <address>", "Not spam, and remove the rule"). The menu's rows each have an icon.
  Close, More actions and the details toggle share the conversation's title row at every width. Status, Assign and
  Snooze (Waiting until while snoozed) live in details. The details card collapses, with that choice
  kept for the browser; without room for it (38rem beside a 480px conversation) its toggle folds an open app sidebar when that
  makes room, and otherwise opens the same controls and context in a sheet. The toggle uses the same rem threshold
  and current root font size as the CSS, so the sheet stays reachable with larger text.
  Details are cards on the panel, each under a small muted caption: Triage (Status, Assignee, then Snooze or Waiting
  until, a row each, its name at the start and its picker at the end) and Customer (their avatar and name, a
  pill at the end when the writer isn't known to be them ("Not signed in": writing without an account, shown as the user
  with their address, the avatar dashed; "Not verified": only an address nobody verified), their address under the name;
  then a row each, its name at the start: their app's id in a small monospace chip of limited width (a long one wraps inside it), their companies
  (comma-separated, each opening its page in Users), their groups and their properties, leaving out `company` when it
  names one of those companies. The address and the id copy on a click). Then one
  card of sections, a line between each, each heading an icon, its name, a count pill and a chevron: Other conversations,
  Feedback (signed-in people only), Activity and Attributes & links. Other conversations lists up to 20 and Feedback
  up to 20 posts and 20 votes, each in a list that scrolls past 15rem, its last row fading while there's more. Other conversations: each row its title on one
  line, then a dot in the status's colour, the status and the date. Feedback: the posts they wrote, then those they voted
  on, each row as the portal board's and the widget's: the status (`StatusLabel`, left out for Open) over the title
  (14px semibold, wrapping), the votes on the right in the widget's grey vote box made smaller (`VoteTally`, 38×42,
  tinted: they wrote or voted for each), shown and not cast; no text, author or Posted/Voted. Attributes & links: Channel, Started and Email verified, then Linked posts ("Link a post" beside
  its heading; "None" while there are none) and Looks related. Activity and, once they have some, Feedback start open,
  and Attributes & links once posts are linked or look related; Other conversations starts folded. Activity is a timeline, oldest first, each step one line: an icon in a
  tint by who did it (green `status-completed` the spam filter, violet `status-planned` a workflow or the AI, blue
  `status-in-progress` the handover, orange `highlight` a teammate or API key, muted the person and Tuti), the step and
  its time (the viewer's) at the end. A run is each workflow that matched ("“No LTDs support” ran"; one that didn't
  match isn't shown), in an "About to go to a person" run after a step saying why ("The AI couldn't answer from the docs"), in
  the look of whoever it came from (the person asking, Tuti's cap, else the AI), the spam filter its verdict ("Spam check passed"), the rest their sentence, wrapping when long; its detail (why, how, or what the workflow did) on hover, or opened below it with a tap, a click or the keyboard. Between two steps a
  dashed line as long as the time between them (on a log scale) with that time ("2 s", "40 s", "6 h"), and after the
  last a line down to Now (with its time): amber, "Waiting for a reply · 6 h", while they wait for the team (open, not with
  the AI, not spam or snoozed), counted from their oldest unanswered message, not the last step.
  "Started from <where>" is the first step once there's nothing earlier; "Show earlier" above the first loads the
  ones before, the step that was first keeping its place and the focus. A snooze's time in a step is the API's words,
  in UTC. A section opened or folded by
  hand stays so in that browser for every conversation.
  Day dividers group each message by its own day in the viewer’s time zone, with "Today · <date>" or "Yesterday · <date>" when applicable. The widget-off notice is
  13px muted text. Inbox layout uses component Tailwind utilities; its message bubbles' fills use
  primary (the team's) and the `inbox-customer` and `inbox-note` tokens in `globals.css`.
  When their columns fit (61rem of sidebar inset for Docs, 52.5rem beside the Inbox's section pane), the Docs tree (240–440px) and Inbox list (22rem minimum, 352px at default text, up to 520px;
  defaulting to the minimum) resize from a 10px handle centred in their gap. Hover, focus and dragging highlight its line in primary; dragging keeps the resize cursor and
  prevents selection across the page. The Inbox maximum also shrinks to keep the conversation at least 480px wide beside visible
  details, recomputing as the window or details change without replacing the saved preference. Details keep a 15rem
  minimum; when the Inbox's actual container cannot fit the list, conversation, details and gaps, their toggle first folds
  an open sidebar if that makes room (left folded), and otherwise opens the details in a sheet: a full-height 22rem sheet from
  the right, over the dimmed page, on tablets and desktops, from the bottom on phones. Conversation actions stay
  beside the subject, which shows its full text on hover (and wraps in full on phones). A Docs page's header is one row that never wraps: a narrow article editor drops its state's details, never its actions. Arrow keys resize by 10px, Home/End pick the limits, and double-click resets.
  Each width is remembered in the browser and restored before paint; folded trees and smaller screens have no handle.
  The conversation title stays in view as its messages scroll, and the composer stays at the bottom.
  The team's changelog (`/changelog`) is one pane and one list: its tags as pills in the header, without counts (most
  entries have most tags) (`FilterPills`, `?tag=`), its search (`PaneSearch`) and New entry; then the drafts in a dashed
  panel under their group label (the one whose release notes wait first, with "Draft with AI" at its row's end while
  its text is unwritten and AI can run, else "Write it"; then the running draft), then the published entries under
  their years. Each row leads with its cover (160px wide, 96 on phones; the 480px size; where any entry has one, an entry without keeps its place
  as a dashed box, so titles line up; with none, no boxes), then its title and one quiet line: the date (when it went
  out, or the day the team dated it, a backdated entry's picked day; a draft's last edit), its tags as words (Breaking in its colour), what it holds or completes (pull requests,
  posts, comments), saying nothing for none; how many reactions it had sits at the row's end.
  A changelog entry's editor sets its title (30px) and text (in the reading style, as its page shows it) in a centred column at a reading width (820px), with Ask AI
  at the column's right edge and the page's comments under it in the same column; it has a sidebar (288px)
  beside the text with a line on its left, as a post's has (under it on phones, after a line; no card), scrolling with
  the page (no scrollbar of its own; the line runs at least to the pane's foot), its groups under group labels, in few
  words: **Status**, one pill (Draft, "Draft · collecting PRs" for the running draft, filled in the primary colour; or
  Published and the date, neutral), "2 lines to fill in" under it in the highlight colour while its saved text has any; **Publish date**, a field
  like the app's inputs with a calendar icon on its right, opening a one-month calendar in a popover (the month centred
  between small chevrons, the picked day in the primary colour, no day after today): a draft's reads today until a day
  is picked (left alone, it's dated the moment it's published; picked, that day), a published one's "Published on 9 Dec
  2026", changed with Save; no help line. Backdating isn't quiet: the popup and the email go as Published in says, and
  What's new counts it new from when it went out, not its date (an imported draft isn't announced in the widget, on the day picked or the
  other tool's, its Email starting off, since the other tool may have emailed it, and sent only if the team switches it on; "Sent from <tool>" where the other tool says it did); **Tags** as chips, all one neutral style (no tag's colour: that's the portal's badge), a picked one
  ticked, bold and a shade darker; **Published in**, then **Who
  sees it** (with reader groups only), a segmented control, Everyone or Some groups, the second showing the groups as
  chips (Everyone is no groups; Some groups with none ticked isn't saved or published, the first chip saying to pick one
  or choose Everyone; on a plan without groups, Some groups opens the upgrade prompt and stays on Everyone), with
  "Only users in selected groups" under Some groups (not once it's been emailed: those it went to keep it), since the
  list, the widget and the email all leave out anyone else. Published in is rows of a label and a switch, no box or
  lines, all on for a draft: Changelog list (off: email only; saved with the entry, so Publish waits for a change to it,
  as for Who sees it), Widget (off and disabled while the list is, "Needs the changelog list" under it, back as it was
  once the list is on) and Email (the subscribers' count under it, its groups' only where it has groups: "3
  subscribers", "No subscribers yet", "No subscribers in these groups"; off and disabled with one short reason where it can't go). The popup and the
  email are picked there, so Publish only confirms; published, they say what happened ("Sent to 3 subscribers",
  "Not sent", and how many people who asked were told). A saved entry has the popup and the email; a new
  one, the list only. Then **Posts it completes** and **Pull requests** (one level of labels, as Tags), each with its action at the label's row's
  end ("+ Link", "+ Add", named "Link post…" and "Add changes…") and its count on a line under it while it has any ("2 posts", "2 merged PRs"): the posts it completes, and its merged pull requests,
  one line each (a `PR #41` chip as Code changes shows them, its title cut to the line; a draft's taken out with ×, their
  line with them; Add listing the ones no entry has, ticked unless Tuti AI found nothing for users in them, with what
  their analyses cost where credits are on; a published entry's listed as they shipped; past five, the rest behind "Show N more", as Docs' "Waiting to publish"); under Posts, on a draft whose saved posts publishing
  would complete (a sample or imported one's too), "Publishing completes linked posts and emails their
  voters." ("Publishing completes linked posts." when nobody would be emailed, counted as the Completed dialog does) The sidebar ends with room for the support chat's button.
  Once it's published, "View on portal" is in the header's More actions, as on a post's page. Its readers' comments sit under both ("N comments", or "No comments yet"; nothing on a draft without any; the thread as on a post, flat; Delete under
  each, Edit under the team's own while it's published). Save sits with Publish in the page's sticky toolbar (at the bottom of the screen on phones),
  and on phones the title shows once, the one to edit, wrapping as an article's does. The featured image (its cover, and its link
  preview) shows under the title across the text's column, as readers see it, with Replace and Remove over it on
  hover, focus and touch screens; without one, a dashed, lightly filled row there (one line high, not pushing the text down; its buttons outlined) adds one
  (picked or dropped; "1200×630 works best" in the button's tooltip, no hint beside it), and Make a cover and Generate (AI images, `ImageGenerator`: the prompt and references
  on the left, the result and its tries on the right; stacked on phones) beside it. One way into AI: while the text is still the pull requests'
  titles or the line Tuti AI wrote for each (untouched: not drafted with AI, edited or reworded on approval), the
  toolbar's Draft with AI (outlined, left of Save: Publish stays the one filled button, asking first); once it's written, Ask AI: over the text on
  the whole text (a draft's Draft with AI in its dialog), and in the selection bar on selected text (`AskAi`:
  presets, the person's last instructions and their own in a dialog; the AI's version under the struck-through
  text, with Accept, Try again and Discard; Accept is an edit like any other, undone with undo).
  Code changes' column is what Tuti AI updates, under To review (updates waiting for the
  team or going out by themselves) and Reviewed, each in two sections, Feedback (posts
  on every board) then Help center (articles, and new articles' drafts), the ones that
  reach the most people first; and Activity, every merged pull request (those with
  nothing to do folded away at the end under the group label "Nothing to do · N" with
  the app's chevron, To review pointing to those not read yet).
  Its list is a pane titled Code changes (the page's heading while nothing is open beside it, a level-2 heading once
  something is), To review, Reviewed and Activity as pills in a row of their own under the title (the pane is too
  narrow for them beside it); they are tabs, not links (the rows' pages don't say which one they're in).
  With at least 61rem of sidebar inset, the list pane sits beside the open page's pane (20rem wide, 24rem from 77rem
  of inset); with nothing open, that pane says what a row of the tab opens, or with nothing in the tab, what
  Code changes is, never an empty panel. With less room, the list or the picked page fills the width, each a pane the
  window's height from the shell's tablet width up, the list scrolling inside it under its header; the page's
  notices (sent here from a review with nothing left, the plan's) sit above the list, or with nothing to list,
  under its header. Opening the first review follows this same layout.
  The post or article picked opens beside it (`/code-changes/feedback/<id>`,
  `/code-changes/articles/<id>`): its pull requests' chips, then what happens to it;
  once nothing of it waits, the next one to review opens by itself. One going out by itself says when in its bar,
  with Dismiss, Stop and Publish now; one a teammate stopped says who and when it would have gone out. A post's review is what
  happens to the post and nothing else: its status change ("Open → In progress · emails up to N people" while it
  waits for the team, as approving it emails them, nobody when it goes out by itself; "Open → Completed · emails up to
  N people"; one waiting because many follow it, "Stays In progress · 42 followers"), "Open the post" as a small outline
  button, the one comment that goes with it in a text box to edit, and one Approve (at once: the status change
  above says whom it emails) and Dismiss in a bar at the bottom; no list of updates, no
  checkboxes, no per-pull-request summaries. Each pull request's part (what it is, why, what
  became of it, its Dismiss and Undo) is in its chip's popover, as on an article's. A link
  isn't a review item (it changes nothing customers see): Tuti AI applies the ones it's sure
  of by itself, and shows none waiting. An article's is
  one view of the whole article, like its editor (`ArticleChangesView`): above it what
  changed, folded away behind Docs' chevron: what the new text says, written with the edits (none when it wasn't, never their reasons
  joined; each pull request's part is in its chip's popover: why, what became of it, and
  Dismiss, Write it again or Undo; a chip whose edit is out of date has an amber dot, and
  once one of them went, focus is on the chip row; when nothing waiting changes the article as
  readers see it, a notice says why: edits written on an earlier version, with Write them
  again and Dismiss them, or changes saved back to the published text; one of them out of date while others show,
  the same notice says it isn't in the changes), then
  the article as readers see it, a segmented Changes and Article at the top (Changes:
  every waiting change inline, removed blocks struck out in the destructive tint, added
  ones in `soft`; Article: the new text alone) with "Change 1 of N" and up and down from two changes,
  the change stepped to outlined; one Approve (publishes it at once; asking first when its changes hold a teammate's unpublished edit) and Dismiss (asking first) in
  a bar at the bottom, flush with the pane's bottom at the end of the scroll too, with Edit before publishing (its editor, whose ← leads back to the review). A new article's draft is
  the same view, opening on Article (its Changes are all of it added), with Docs' collection picker in the bar saying
  where it goes and putting it elsewhere (last there, or none; no line under the title says it, except for a draft
  going out by itself, which has no picker: "A new article, in Billing, after “Invoices”", "in a new collection,
  Exports", or "in no collection"), and its Approve publishes it (Approve and publish, a split button), with Approve as a draft in its menu. Edits on a draft (an article not
  published) are the same view, the Changes against its text before them, with Edit the draft and Approve (they stay in the
  draft, which the team publishes from the help center). In the article's
  editor, a save refused because the article changed since it opened (Tuti AI's
  edit to the same part, or a teammate's save) keeps what was typed and shows the
  newest version beside it, to merge by hand; the next Save goes on top of it.
  The team Docs workspace is panes (`PaneLayout`, 8px apart) on the canvas: the tree, styled as a section pane, then the
  page, and beside an article's editor its tools; no breadcrumb bar or embedded preview. Its tree defaults to 274px and
  owns the "Help center" title row (search, open on help center, fold) and navigation; below 61rem of sidebar inset width each
  page header's round "Browse the help center" button opens it as a sheet, including App navigation. Moving back to an inline tree
  closes and resets the sheet; Search the help center opens the command menu in either layout. Each page's `PaneHeader` stays at
  the top of its pane as it scrolls; a tab's and a collection's views are pills (a tab's in `?view=`) on a row of their
  own under it, and a page's way back ("Help center ›", or the collection's name) precedes its title. The header follows its
  pane's width (`@container/docs-page`, so the tree's width counts), not the window's: "View on help center" is an
  outline button in words, under More actions in a pane under 44rem, where Add content is its "+". An article's editor keeps its title in its text (`titleInForm`: the header's heading for
  screen readers); its header row has the way back, then the publishing state and live Open link, Saved (Save while there
  are edits), Publish and More actions; a published article's date opens from its pill on hover or a press (in words beside the Unpublished changes pill). As the editor's pane narrows (a container query on it, not the window: the tree's
  width and the tools count) the details beside the badge (when it was edited, how it's listed) and Open go first, then the badge, and the Unpublished changes pill becomes its
  dot. New and saved articles use the same inset thresholds for editor padding and formatting controls.
  The formatting row stays pinned while the article body scrolls. Settings,
  History and Verify share one collapsible card (20.625rem, 18.75rem below 77rem of sidebar inset width), opening from icons at the
  end of the formatting row. Below 76rem of inset width the tools use a bottom sheet so the editor keeps its room,
  even with the app sidebar open. Narrowing the inset closes an open card without opening a sheet; its Settings draft
  stays until the user explicitly closes or saves it, and clicking Settings again opens that draft in the sheet.
  Focus inside a closing card returns to that tool's toolbar button. Saving keeps the visible fields current while the panel closes.
  Collapsing the card returns its space to the document. These layout thresholds
  follow the inset and the current root font size in both CSS and JavaScript.
  History keeps a timeline and an inline comparison under the selected version, with the full comparison available.
  Verify keeps its runs, source evidence, sentence jumps and fixes to review. Unpublish and Delete stay under
  More actions; the Unpublished changes pill opens Review and Discard. The text remains capped
  (46rem with sections, 43rem without), and the title wraps. A new article includes an optional
  description and its collection beside Draft. Collection settings keep one Save with the title.
  Docs' home has Verify all on one line, "Check articles against your code": a dialog saying what it will cost first (credits, or how many AI
  runs), then, started or opened again while it runs, how far it's got ("Checked 3 of 12
  articles", a bar) and at the end what it found, with Review in Code changes. Its fix is a part of
  the article's review like a pull request's, named Verify. A pull request's
  activity page (`/code-changes/activity/<id>`) has its chip, what changed for users,
  "Why" folded away (the app's chevron), and what it touched as a tree (Help
  center → collection → article, then Feedback), each opening its review, then
  "Changelog: <release>". On phones
  and tablets it's the list right under the page's title, then the page picked.
  Users is a pane (Panes): People and Companies as pills in its header, Sync from your app at its right end, its
  tables on the pane at its whole width: who (name, email, and their id from tablet width up), the properties the team
  picks, headed by the team's name for each or the key in words ("plan_name": "Plan
  name"), their groups in a column, then what they did. A person's page is a pane too, "All users ›" before their
  name in its header (on phones "‹ All users", the name for screen readers): their avatar, name, email and id first,
  then their profile (groups, properties, on a muted fill) beside all their posts, votes and conversations, each
  status a badge (one column on phones).
  Tabs come in two styles. Switching a page's views or sections (Feedback's
  statuses, Users, a docs tab's Content, Access and
  Settings, a collection's Content and Settings) is
  pills in its pane header (`FilterPills`, under Panes; Reporting's AI conversations), and on the portal a list's views are the same pills (the changelog's tags, a board's sort) and the docs tabs are underline tabs under the site bar (`PartRow`); switching a control's mode is a segmented
  `Tabs` (the reply box's Reply and Internal note are underline tabs across the top of its card instead, under Inbox) (Code changes' To review, Reviewed and Activity are tabs drawn as pills, as `FilterPills`). Filters are chips, not tabs, except a list's one filter that splits it into views of itself: the
  portal changelog's tags (All, New, Improved, Fixed, each with its count) are `FilterPills`, as the board's sort, so
  the portal's lists read the same way, and the team's changelog has the same tag pills, so it reads as its portal does. A portal board's status is a menu at the end of its sort row (each status with its
  count): a second row of chips or tabs would put more between the visitor and the list. Below `lg` the board's pills
  wrap instead, so nothing sits off-screen: the status menu beside the board switcher, the sorts under them (A board). The portal roadmap's three columns, one at a time on phones, are a segmented control:
  three fixed parts of one board that always fit, side by side on wider screens. A row of tabs
  never wraps, except a portal board's pills on phones (one with more than fits puts the rest under More): too narrow, it scrolls sideways, with the active tab scrolled
  into view, faded at the end that has more (`useScrollingRow`; the portal's
  parts and their rows too). Settings has a section pane of its own (Panes), in groups (a drawer from the page's header below 48rem of sidebar
  inset); it opens on General. A search field tops its menu ("Search settings", the drawer's too): typing cuts the menu to
  the pages it finds, a matched setting's name under its page; "No settings match" when none. A setting lives under the product it changes; what several products share sits in
  Project, Tuti AI and Connections. The groups and their pages, in order: Project (General, Team, Billing, Languages,
  User data), Portal & widget (Branding, Navigation, Widget, Address with its Old addresses, Access & sign-in),
  Inbox (General, Email, Spam filter, Workflows), Feedback (General, Boards & tags), Changelog (Changelog), Help center
  (Help center), Tuti AI (General, Answers, Code changes, Screenshots), Connections (Integrations,
  MCP & API, Import & export); a page that will merge into another (docs/plan.md, Settings, renamed and regrouped)
  sits beside it until it does. Each of its pages is a `SettingsPane`: a
  pane titled by the page under its menu group, with a line under the title on what the page decides only where the page doesn't already say it (Settings rows), then its `SettingsCard`s (a form that isn't a row in a
  `SettingBlock`); the pages about how the portal looks (`PORTAL_PAGES`: Branding, with Search & sharing and Custom
  code as its cards, Navigation, Widget, and Help center, with Home and Article page as its cards) are `PortalSettingsPane`s instead, their settings beside a preview
  (Portal settings, below; a card about another of the portal's pages opens it there on focus or a press in it, `PreviewShows`). Reporting is a
  `SectionPane` (Help center, AI support, Inbox, each page with its icon; a drawer on phones), its links keeping the
  range. Each report is a pane (`ReportPane`): its title in the `PaneHeader`, the date range picker at its right
  (`?range=`; on phones in a row under the title; each range's dates in its menu, none beside it); never a sentence
  under it. Its numbers sit in one strip as `StatStrip`'s (`Stats`, each `Stat` a
  labelled group of its label, number and change, nothing more: a note only it can give behind an ⓘ beside the label;
  its label, number and line rows shared with its neighbours', so a label on two lines moves them together; as
  Ferndesk's, its change on as many days just before as a badge (said in its spoken text), `soft` when
  better, `destructive` when worse, `secondary` when neither, with an arrow so it isn't colour
  alone, and a line of the range's days in its chart's colour: `countTrend`, `shareTrend` in
  points, `timeTrend`), then a chart (`DailyChart`: a bar a day up to a month, a week up to a
  quarter, else a month; a bar's numbers on hover) and the lists behind them. The Docs home starts
  with live articles, views and helpful votes for the last 30 days, followed by Waiting to publish and Most read
  side by side (stacked on phones). The queue shows three saved versions, expands to the rest, and confirms
  Publish or Publish all before taking them live. Verify all sits below; the header's View on help center opens it live. Collections
  and tabs remain reachable in the tree. A collection's page is a flat ordered table with article state, views,
  helpful votes and updated date; Content and Settings sit under its header. Collection settings are Settings' cards of
  rows (Settings rows): Details, then Access ("Who can read" and "People without access" as dropdowns, with a line on
  the choice picked or what it inherits and the rest behind the ⓘ; the groups to tick under "Specific groups"), a single Save beside the title and Delete in a card
  of its own at the end. Tab pages
  keep Content, Access and Settings. Recently deleted articles can still be restored from the overview.

- **Sidebar** (`AppSidebar`): its groups one under the other with a line between them (no gap
  pushing the last to the bottom); the page open is a raised neutral pill (the card's colour with a ring, semibold; green is for a page's own menu); a count
  is a small filled pill (11.5px semibold numerals, 16px tall, "99+" past 99), filled in `beak` (orange; in the app's own look, lime with ink numerals) where people wait on the
  team (the Inbox's open conversations), neutral otherwise (Feedback's to triage, Code changes' to review); on the collapsed
  rail and the phone tab bar it sits on the icon's corner, cut out of it by a 2px ring of the rail's colour (the card's on the tab bar's open tab, which the pill sits inside).
- **Sign-in pages** (sign-in, sign-up, forgot and reset password, invitations): in the visitor's own
  light or dark, as the app is, in the home page's look (`account-look.css`; "The home page's own look" above): the form in a card with the ink outline and the hard shadow (in dark, both in the olive band's hairline grey), its title in Roboto at 26px, its own action the lime button with the arrow in an ink circle; the rest of the marketing site (`apps/marketing`) is light only (it never sets the dark theme), though a page may set dark brand bands inside it (the forest-green sections and final band of the earlier home page at `/old`, `landing.css`; the olive bands of the home page, `(home)/home.css`, and of the site's other pages: their footer, `(site)/site.css`, and the feature pages' closing band, `features.css`).
  Continue with Google and Continue with GitHub are both outline buttons with their marks, under
  nothing louder than the form's own primary. Their header (the account pages' layout, under `/app/auth`)
  is Tuti's logo alone, no Sign in or Start free: the form is the way in. On phones no keyboard hints (`Ctrl K`).
- **Portal settings** (Settings' pages with a preview: `/app/<project>/settings/<page>`, `lib/portal-pages.ts`; Customize's
  old addresses send people on to them). `PortalSettingsPane`: one pane, the page's title and the line
  under it (as `SettingsPane`'s) in its header with "Save changes"; its settings in a column (cards inside) and beside it, from 61rem of the shell up, the
  portal it changes in a browser frame at desktop or phone width, light or dark (or the page's own preview: the
  widget, a search result), each scrolling on its own; with less room the preview comes after the settings. Settings
  that change how the portal looks go here. A page's forms use `useCustomizeForm`: "Save changes" saves every one with
  a change (enabled once something changed), and `toDraft` shows a change in the frame as it's made (the portal's
  `PortalLookProvider` takes it); leaving with changes not saved asks first. Tuti's own chat launcher stays off these
  pages: their previews show the project's widget. Address and Languages, with no preview, aren't
  among them (`PORTAL_PAGES`): each is a `SettingsPane`, and the launcher shows there as on other settings pages.
- **Portals** (the public portal's own look: one page header, rows on the paper, a plain rail, a calm shell):
  - **Look.** Inter for headings and text by default (preloaded; headings 650, tracked −0.022em; body 15–17px); a project's own
    fonts (Settings → Branding: `headingFont`, `bodyFont`) still win, and the portal's dialogs and menus take them too.
    Portal-only tokens in `globals.css` (`:root:has([data-portal-top])`, so the app keeps its own): stronger lines on the
    paper (`border` 0.87 L, `input` 0.81 L; rows' hairlines the lighter `divider`, 0.925 L), secondary text at 0.48 L, a neutral dark mode (background 0.165, cards
    0.205, lines 0.32/0.40, chroma ≈0.005; green stays the accent), 14px cards and 10px controls (`--radius` 0.625rem),
    a soft card shadow (`shadow-card`).
    Statuses there are one hue each in both themes: Under review violet, Planned blue, In progress orange, Completed
    green, Open grey (`status-*` overridden), shown as `StatusLabel` (its icon and name in its colour: eye, calendar, a
    half-filled circle, a circled check) or `StatusPill` (the same on a light tint of it). People's initials are one
    neutral style (`PortalAvatar`; the `avatar-*` tokens are all `secondary` there), the team's soft green.
  - **Accent.** "Green" on the portal means the project's accent (Settings → Branding), Tuti's green only when it has
    none: `brandCss` (`lib/colors.ts`) sets `primary`, its text, the focus `ring` and the `soft` tint and its text (at
    Tuti's own tints' lightness in each mode, in the accent's hue) on the portal's pages and the widget's panel. Used
    sparingly: the accent is only the letter mark, the page's one filled primary, links, numbered lists' numbers in any rich text (semibold; bullets stay muted), a docs article's collection over its title (an API operation's group), an API operation's field names and its path's parameter chips, focus rings, toggles that are
    on, a vote cast (its soft tint and a thin inset ring in it, the chevron in the accent: never a fill alone, as a grey or
    black accent's tint is near the grey; your own changelog reaction the same), the open part's underline in the header, the docs "On this page" sections whose headings are on screen (their names and their stretch of its line), the changelog's month index's months whose entries are on screen (the same), the docs tree's current page (its text, a little heavier, no fill), the team's replies (a soft tint), the picked board on the widget's new-post form (its soft tint, text and a border in it; the others outlined) and a filter that is set in the widget's Feedback filters' row (the same; the dot on its Filter while any is),
    the widget's header and launcher (unless Settings → Widget gives it a colour of its own, or the accent wouldn't stand
    out on a light page and a dark one: the launcher is one colour on any site, so it's the brand green then). Every
    other selected state is neutral (`bg-accent text-foreground`): the open board in a rail, the picked pill, the open
    item in a nav list, the phone menu's part. What keeps a colour of its own, whatever the
    accent: statuses (Completed stays green: it says what happened), destructive red (a Breaking changelog tag too), the info
    blue, the unread orange and people's initials. Tuti's mark has no colour of its own on a portal (in "Powered by tuti", on sign-in's "Continue with your Tuti
    account", in empty states and on pages' share images): grey, in the text's colour with the beak lighter (`TutiMark mono`), as Tuti's green and orange clash with a team's colours. The badge's "tuti" is drawn (`TutiWordmark`), so it stays in Tuti's font whatever fonts the team picks. The portal never uses the app's own green tokens (`series-*`, `chart-*`, `kind-*`), and
    `e2e/accent-colour.spec.ts` checks every page type and the widget in light and dark for any green but those.
  - **Surfaces.** One level: the paper, and cards (`bg-card shadow-card ring-1 ring-card-edge`: the soft shadow, no
    outline in light, a faint ring in dark) only for one object (a roadmap idea, a board, a collection, a form).
    Lists are rows on the paper; hairlines only between rows, in `divider` (every default border on the portal is one;
    lighter than a control's edge), and the header's bottom line, the changelog's timeline
    and `kbd` keep theirs. No rule under a page's header or above the footer. Asides (empty states, "Can't find it?",
    callouts, tags) are fills, not outlines. Controls keep their edges: fields and search boxes (`border-input`),
    focus rings, and an API operation's request bar (a hairline `divider` box holding Try it, as Mintlify's: no card shadow). Secondary buttons are grey fills without an edge (the `outline` Button variant takes the `secondary`
    look there, by the `portal:` variant), round icon buttons too; filter pills (`FilterPills`) have no outline, the
    others muted text on the paper and the picked one the neutral fill; vote boxes and counts are grey fills (voted the
    `soft` tint with a 1px inset ring in the accent, a completed idea's the Completed tint). The page keeps the scrollbar's room (`scrollbar-gutter:
    stable`), so the header never shifts between short and long pages.
  - **Page header** (`PortalPageHeader`): every list and detail page the same shape, on the paper (no header card):
    the back link, a 36px title (28px on phones) and its one muted line, then one row with the pills on the left
    (`pills`) and the actions on the right (`actions`, the page's one filled primary last); on phones the actions
    beside the title (`phoneActions`: round icon buttons, a round + primary). No rule under it.
  - **Header.** The logo, or without one a square in the brand's colour with the name's first letter, then the name;
    the four parts (Feedback, Roadmap, Changelog, Help center (at `/help`); `components/portal-nav.tsx`) in medium weight, the open one
    underlined on the header's bottom edge; Sign in a secondary (grey fill) at the end; 64px tall (56px on phones). Its contents in
    one 82rem container on every page (100rem from 1536px), so the logo never moves between parts; the pages' own containers sit
    centred under it (Docs' tree and "On this page" span the window instead).
    On phones the header is one line (mark and name, Sign in or the account, the
    menu): the parts are in the menu. Under it, on Docs, the docs tabs' row when there are two or more: an underlined row
    the whole width, scrolling sideways on phones, the open tab underlined in the foreground (the accent's underline is
    the site bar's); the site bar's line moves under it. It's on the docs home, a tab's, collection's and article's page
    and the search results, and nowhere else on those pages (Feedback's boards are in its pages: pills, a board's rail and
    switcher). Feedback opens the boards' overview (one board: that board). A "Powered by tuti" footer under a line; under it, unless the team turns it off (Customize → Branding),
    the reader's light/dark switch: three small muted icons (System, Light, Dark), no edge, the picked one on a muted
    fill (none on the app's own domain, where the theme is the app user's).
  - **Feedback's overview** (`/feedback`, with two or more boards; one board opens it): the shared header, "Feedback"
    and "Vote for the ideas you want most, or share your own.", the board pills on the left (All boards and each board,
    with their ideas not done yet), on the right the search (it looks through every board shown, every status), Get
    updates as a round bell and **New post** (`NewPostMenu`: each board's own button text with its name under it). Then
    one card per board (its name, description, its top three open ideas by Trending as rows: a vote chip, the title, the
    status; then "N ideas still to come" and "Open board →"), and "Recently shipped" as rows on the paper (the latest
    three across boards, with the day). Phones: round search and a round + beside the title, the pills scroll, Get
    updates under the content.
  - **A board** (the visitor's job: is my idea here? then vote or post it): the shared header, no card: its name, its line
    (the team's description, else "Vote for the ideas you want most, or share your own."), then one row: on the left the
    sort pills with icons (Trending flame, Top trending, New clock, Mine), a separator and the **status menu** as a pill
    with a menu ("Not done yet 8"; a status in its icon and colour): links with counts, Not done yet (the default), each
    status with ideas on the board, then Every idea. On the right the Portal board search above (after a typing pause it
    replaces the current URL without adding a history entry; Enter submits a new entry. Back and Forward cancel waiting
    typing and update the box only when the URL's search changes, keeping unsent words through sort- or status-only
    history changes. Links restore the destination's search; opening a link elsewhere leaves this page's search alone),
    **Get updates** as a round bell (a popover with where the reader stands, the changelog by email, "Read the
    changelog" and RSS), and the page's one filled button: the board's own Button text (Settings → Boards & tags; "New post"
    without it). It opens the board's form in a dialog, `NewIdea` (its details written in the reading style, as the post's page shows them; Type scale), open as the page loads with `?title=` or `?new`;
    signed out its title and "Sign in to post", which comes back with the title; without JavaScript the old box is in the
    page; after a search that found nothing it reads "Not here? Post it", and the empty list has "Post it as a new idea".
    Then the rows on the paper between hairlines, as the widget's and the inbox panel's (one feedback row): the status
    label above the title (13px, none for Open), a 14px semibold title, one line of its text cut off with an ellipsis, a
    13px byline (a 16px face beside the name, when, "· N comments", none at 0; never its board), a boxed vote on the right,
    centred (`VoteButton shape="compact"`, the widget's: chevron over the count, a grey fill; voted, the accent's soft tint with a thin inset ring and the chevron in the
    accent; a completed idea's a green-tinted box with a check). Under the default list "That's all N ideas still to come
    in <board>. Share yours"; under a search's results "Not here? Post it". The rail, a plain column (no card) with
    sentence-case labels: Boards (the open one a neutral fill, counts) and Recently shipped, the latest as one line
    ("Shipped 9 Nov: <title>"; the rest under Completed in the status menu). Phones: one title row with a round search (its
    field in a popover) and a round + named by the board's button text; then two rows of pills, nothing off-screen:
    the board switcher (a menu pill named after the board: All boards and each board; a long name cut short) with the
    status menu on the right, then the sorts (one board: the sorts then the status menu, wrapping); the shipped line
    and Get updates under the list.
  - **A post**: the shared page header (back link to the board, the 36px title, 28px on phones), the byline, then the
    status pill and "Expected <month>" with a calendar, the body in the reading style (Type scale). The rail is a plain column, no card:
    **Upvote** with the count after a rule (`shape="upvote"`; the page's one filled primary before voting; voted,
    "Upvoted" in the accent's soft tint with a thin inset ring in it), Subscribe a secondary grey fill with "Get an
    email as it moves forward and when it ships." under it (In progress: "when it ships") (Unsubscribe quiet, without the line), the voters' faces under a "Voters" label, then
    under one line Board, Status, Expected and Posted as rows without lines between them, Copy link and Share (the
    device's share sheet, where it has one) as round icon buttons, "Have another idea? Post it". On phones and tablets
    the same actions in one row under the body (Upvote widest, Subscribe without its bell; the row wraps rather
    squeezing Upvote), "You'll hear as it moves forward and when it ships." (by its status, as the hint) and the voters under them. The thread: "N comments" and its
    sort, the comment box under them (the face, the box, a grey Comment button: Upvote stays the one primary); signed
    out, one "Join the conversation" bar (a fill, Sign in a secondary) instead; where the project takes guests, the box
    without a face, with "Name (optional)" and "Email (optional)" under it the first time, and Upvote votes (its first
    vote asking the same in "Vote as a guest"). One's own held comment says "Waiting for approval". The team's replies on the accent's soft
    tint with a 2px accent rule and the Team badge, status changes inline with the status's icon and pill. Similar ideas
    as rows on the paper under the thread.
  - **Comment threads** (the portal's post and the team's): "N comments" with "Oldest first ▾" at its right (Newest
    first; kept in the address as `?sort=newest`, shown once there are two). Under each comment **Reply** and a heart
    with its count ("Like" at none; liked, filled green); signed out, both are links to sign in, as voting is. Replies
    are one level deep: indented to the comment's words, oldest first under it whichever way the thread is sorted;
    Reply on a reply answers the same comment. Comments' text is in the compact style (Type scale). Reply opens one box under the thread's last reply ("Reply to <name>…",
    Cancel and Reply). A comment whose parent is gone (its author's account deleted, Tuti AI's comment undone) stays,
    as a comment of its own. Internal notes have neither: only the team sees them.
  - **The roadmap**: the shared page header (`PortalPageHeader`): "Roadmap", its line with "Sign in to vote." after
    it, then the boards as pills with their ideas' counts (`FilterPills`, All boards first, `?board=`) and the one
    primary at the row's end: on every board "New post", a menu of each board's own button text with the board's name
    under it; on one board (picked, or the only one) that board's button text ("New post" without one), straight to its
    form (`NewPostMenu`). On phones it's a round + beside the title, named the same. Then three open columns headed by
    the status's icon, name and count and its meaning, no line under them (the headings stick just under the site
    bar while the cards pass under them, on the paper, each over its own column; no hairline when stuck either: the
    cards' edges sliding under the paper read as the cut); a card per idea (the board, the title, two
    lines, "Expected <month>", the poster, the comment count and a vote chip, `shape="chip"`; "In the changelog →" in
    the accent on a shipped one); an empty column a soft fill, "Nothing here yet.". On phones one column at a time,
    picked from a segmented control over them (`?column=`; the portal's only segmented control), which sticks under
    the site bar on the paper as the cards scroll; switching from deep in a column opens the other at its first card.
    Focus moving up a column scrolls the card out from under the stuck headings (the cards' links and buttons get their measured
    height as scroll-margin, so the switcher's own links, stuck, don't count as hidden).
  - **The changelog**: the page header (`PortalPageHeader`): "Changelog", "What's new, improved and fixed in
    <project>.", then one row: the tags as pills (`FilterPills`, links, `?tag=`, All and only the tags its entries
    have, each with its count) and RSS (a round grey icon button) and **Subscribe** (the one filled button; a popover
    with the email form) at its end; on phones a round RSS and a round filled bell beside the title. On wide screens a
    timeline: each entry's short date and a neutral dot (a ring in the muted text colour) on a `divider` line in a
    110px margin; beside it the grey tag (Breaking destructive) above a 28px title, then an excerpt of the text, plain
    (no images, embeds or code) and linking to the entry's page: every entry its cover (if it has one) framed as a
    card, the first loading at once and the rest lazily, then up to three lines, fading out where they're cut. Then "Built from an idea · N votes →" (a grey pill; with more than one idea, each pill shows its title; with one,
    the title is read out after the pill's words) it shipped, and its reactions as grey pills, the emoji grey until
    picked (your own the accent's tint and ring); a line between entries. A "Jump to month" index beside the list past
    eight entries, a line down its left as the docs' "On this page" (the months whose entries are on screen in the accent,
    their stretch of the line too, a dot at its end, sliding as the reader moves on): every month,
    the index scrolling itself to those on screen where it's longer than the window, under "Jump to month" and
    without a scrollbar (one would sit over the counts): the edge months are cut off past fades. An entry's page: the page header (← Changelog, the 36px
    title, its tags and date under it), its text in the reading style (Type scale), the reactions, its comments under a line, then "Get updates by email" as a plain
    section under a line (no card), its Subscribe the page's one filled button (nothing there for a reader who gets it
    already; one it can't reach, by their own opt-out or a blocked address, gets a line saying so with Manage). With two or more headings and a
    window of 1360px or more, its sections in the right margin ("On this page", as an article's: the line, the accent
    stretch and its dot), staying in view under the header. The comments: "N comments", the box (the
    face, the box, a grey Comment button), or signed out a fill with "Sign in to comment." and Sign in, then the thread
    oldest first, flat (no sort, Reply or Like: a few reactions to an announcement, not a discussion), the team's tinted
    as on a post; Edit and Delete under your own, Delete asking first.
  - **Sign-in**: one card (max-w-sm, the width and offset of every sign-in page) under the portal's mark (its logo, or the letter square), "Sign in to <project>",
    "Vote, comment and follow ideas. We'll email you as they move forward and when they ship.", the email with a mail icon, **Email me a sign-in
    link**, "Use a password instead · Forgot your password?", then under a line "New here? Create an account" and
    "Team member? Sign in with Tuti". "Forgot your password?" there is the same card: its centred title and 44px
    field and button (the `portal:` classes in `password-reset-forms.tsx`); on the app it keeps the app's sign-in look.
  - **Account** (`/account`): the page header ("Account", "Signed in as <address>"), then a section list beside the
    sections, one page: Profile, Emails, Your posts and Your votes with their counts, the current one a neutral fill as
    the board rail's (`AccountSections`; each jumps to its section, `#profile`…, and the one scrolled to is marked). On
    phones the list is a row of pills that scrolls sideways and jumps the same way. Each section a heading and its muted
    line over its content, the pages' full width: Profile one card row (the face, the name, "Change your name in your
    Tuti account", and **Sign out** a quiet text button at its end, the page's only one); Emails one card of switch rows
    with no lines between them, but one above "Email me nothing", which turns off the rest; Your posts and Your votes as
    rows on the paper (a grey vote chip, the title, its status), none a soft grey fill with the reason and "Browse ideas".
  - **One-message pages** (the changelog's email links, unsubscribe, the SSO error, a page not found):
    one card (`PortalMessage`, max-w-sm) with a tinted icon, a 20px heading-font title, 15px text and
    full-width buttons, centred in the page. The 404 is the portal's (`not-found.tsx`), in its header
    and footer, no part marked, with links to Roadmap, Changelog and Help center. Sign-in pages (sign-in,
    forgot password, the link's page, the SSO error) are the same width at one fixed offset under the
    header, cards without a line inside them, which has no Sign in there; the SSO error says it in plain words first, the technical
    detail as a small footnote, "Try again" its primary.
  - **Docs** has one box for searching and asking, the header's ("Search or ask AI" with Tuti AI on, ⌘K; below
    tablet width a line of its own, the whole width). Searching never happens in the box itself: it opens the search
    dialog (`DocsSearchBox`), where "Ask AI" hands the question to the assistant, and before anything's typed "Open the
    assistant" goes back to the conversation as it was. The assistant is the widget's, the one conversation with AI
    answers: the portal opens its own widget with it (`Tuti.open({ ask })`), and has no panel of its own. Its results
    page says what it's for ("Results for “invoice”"), the first tab marked, the results rows on the paper. On phones and tablets the header's menu
    button (`PortalMenu`) opens a full-screen menu with the parts (phones), the current part's navigation (the docs'
    tree, the boards) and the team's links. The header and the part's row stay at the top as the page scrolls, phones
    included (`PortalTop`; their height is `--portal-header-height`).
  - **The docs home** (a tab's overview; the portal's one hero, no glow): centred, the team's title (default "How can we
    help?") and subtitle, the big box (from tablet width, where the header's is hidden: the same box) with ⌘K and
    **Ask AI** at its end (the page's one filled primary), and the three most-read articles as chips (grey fills); then a
    card per collection (its icon on a 40px neutral tile beside its name, the description, how many articles the reader
    may open at the bottom; two per row), Popular articles as rows on the paper in two columns (three or more, a tab's
    own), the articles in no collection as rows, and "Can't find it?" (Contact us, `CantFindIt`) where the project answers messages,
    a soft grey fill. The overview takes the container's width.
  - **Content first.** A page's core content gets the room it needs before anything goes beside it: a long read (an
    article with sections) 70–80 characters a line, from 1280px up too. Short pages and lists stay as compact as
    reads best (a wider short article or collection only stretched, in blind reviews): the measure is what the visitor
    came for, not a share of the screen. Side columns
    are slim and quiet (muted type, nothing heavier than a hairline competing with the content); what a reader may want but
    didn't come for sits one click away (a menu, a disclosure) rather than in another column.
  - **An article**: the tab's tree on the left (`DocsLayout`, 16rem, a plain column the page's height): each
    collection a section (28px apart), always open: its name an 11px semibold uppercase heading, tracked 0.07em (no icon,
    no chevron), with its pages flush under it (14px on 21px lines, 31px rows, as UserJot's; a soft grey, `tree-foreground`, as light as
    4.5:1 on the page and the phone menu's sheet allows, so the current page and the headings stand out), a collection inside it a row with a chevron that opens (`<details>`, the page's own open), and
    the current page in the accent; the articles in no collection under a line. An API reference's part of it (`ReferenceTree`)
    reads the same (Overview, its groups' 13px semibold headings), each operation's method a pill before its name in a
    44px column (10px semibold monospace, small corners (`rounded-sm`, the radius scale's, about 6px on the portal)) so every name starts at one edge and wraps under itself: a soft tint of
    the method's own colour, like a status's, never the accent (GET and query blue, POST and mutation green, PUT and PATCH
    orange, DELETE red as "DEL", subscription violet, others grey; `api-method.tsx`; at least 4.5:1 on the tint), filled solid on the current
    operation (white text, the paper's in dark mode). Then its collection's name alone (14px, medium, in the accent, a link), a 36px title (28px on phones; 550, tracked −0.5px) with Reading mode (a ghost book icon, named in its tooltip; from tablet
    width, on an article with sections) and Copy page beside it at the right (under it on phones), the team's own description
    under it at 18px (none when they wrote none; never the text's start), "Updated <date> · N min read" (about 200 words a minute), and the text at 16px/28px in a soft grey (`reading`: the text's colour a step toward the paper; bold, inline code and headings in the text's colour; `article-text` on top of `rich-text`, the reading style: the same in the app, in Code changes' preview and in the article's editor, which writes in it): 24px section headings at 550, steps numbered in grey circles, inline code,
    details blocks and callouts as grey fills (a callout: quotes, with an info-blue rule and icon), code blocks as cards with
    a grey strip above the code, no line under it, holding Copy (`CodeCopyButtons`, never over the code) and the block's label
    or code tabs; the code scrolls sideways under it, a long line faded at the edge while there's more, and on a touch
    screen a thin bar under it). At its end, after a hairline rule: "Did this answer your question?" (15px, muted) with
    two faces at the row's right, No (a frown) then Yes (a smile), 20px in a hairline-outlined pill (the one picked in
    the accent; two answers, not three: a middle one tells the team nothing to fix). No Contact us there: the widget's
    launcher stays on the page, as on the portal's other pages. Then, where the reader has the assistant, an "Ask a
    question" bar, as Mintlify's (`AskQuestionBar`): held 18px above the window's bottom (and its safe area) in the text's
    column, at the article's end its own place, so it never covers what follows; a rounded-full field on the card colour
    with a soft shadow (deeper in dark mode, so it lifts off the page), ⌘I / Ctrl I (from tablet width; the shortcut
    focuses it unless the reader's typing elsewhere or a dialog or menu is open) and a round accent button with an up
    arrow, faded until there's a question. Enter asks the assistant and empties it. Where the text's column reaches the
    launcher's corner (below 69rem beside the tree, 80rem without one), the bar stops 68px short of it on the launcher's
    side; a new announcement's popup shows above the launcher as on any page; what scrolls into view stops
    above the bar. Then Previous and Next as hairline-outlined cards (no fill or shadow): the title first (16px medium,
    one line, cut with an ellipsis) over "‹ Previous" or "Next ›" (14px muted), Next at the right. No related articles.
    The bar is not on the docs home
    (its search has Ask AI) or API pages. With two or more
    sections (headings with text: one left empty isn't listed or counted), "On this page" on the right from 1280px (13rem, after a list icon; a line down its left that steps in at subheadings; the sections whose headings are on screen in the accent (none: the one being read), their stretch of the line too, a dot at its end, sliding as the reader moves on). With a tree, the docs
    span the window, as Mintlify's: the tree at the window's left padding (24px, from tablet width; it doesn't line up
    with the logo, and the header and docs tabs' row stay in the header's container) and "On this page" at its right padding. The text is a 648px (40.5rem) column between the two, never
    wider, centred in the window from 1280px (where both side columns grow alike); below 1280px "On this page" is a compact
    menu under the title and the text is centred in the room right of the tree. Without sections the text is the same
    column in the same place, with the outline's column left empty, so moving between articles never shifts it. Pages
    without a tree (a tab's overview; search results or an article in a tab with nothing listed) keep the header's container
    (79rem, from 1536px 97rem) from the logo's left edge. An API operation's page is centred right of the tree, at most
    61rem (79rem from 1536px), and from 1536px gives the extra room
    to both of its columns there: the examples three-quarters as wide as the page, at least 26rem (26rem below 1536px).
    Its text, as Mintlify's: the group's name small in the accent over the title (34–36px at 550, Copy page at its right,
    under it on phones), the description's first sentence under it at 18px in `reading` (when it opens with plain words and
    doesn't repeat the title), then the request as one hairline-bordered rounded box the column's width: the method a
    pill in its colour's tint, the path in monospace with each `{parameter}` a small accent-tinted chip, Try it the accent
    button with a play icon at the right. The rest of the description follows as an article's text (16px/28px). Then
    Authorizations, Path and Query parameters, Headers, Body (its content type in monospace at the heading's right) and
    Responses, each a 19px semibold heading over a hairline; a field a row between hairlines: its name in the accent's
    monospace (600), grey chips for its type and where it goes (`string`, `header`, `enum<string>`), "required" a red-tinted
    chip, its description at 15px/24px, its limits, default and allowed values as chips under it, and "2 properties" a
    small outlined toggle opening the nested rows behind a rule. A response's row: its status's dot and code, its
    description, its content type at the right.
    The examples are cards (Mintlify's) that stay in view under the header as the page scrolls, from 1280px: the request
    (the operation's name at 13px medium, the language as a compact dropdown, Copy as an icon), then the responses
    (statuses as tabs, the picked one in the accent with an underline, and Copy); a GraphQL operation's variables get a
    card between them. Each is a soft grey fill (16px corners) around the code in a white panel (`card` in dark; a
    hairline, 12px corners) at 12.5px on 21px lines. Long lines are cut at the edge (still selectable; Copy takes them
    whole) and a card taller than the room left scrolls its code inside itself, never the column. Below 1280px the cards
    stack under the text and their code scrolls sideways.
    **Reading mode** hides the tree and "On this page", leaving the article alone; the same
    button (pressed, soft green) brings them back. Remembered per browser (`localStorage`, set on `<html>` before the
    page shows, `lib/docs-reading.ts`). A collection's page: its icon and name, a card
    of its articles (rows with a chevron), then a card per collection in it.
- **Widget panel** (`/widget` on the portal, framed on customers' sites; floating on the portal it stays below the portal's
  header, `--portal-header-height`, so the header's buttons stay in reach): a
  header of the project's logo and name and Close on the tab's own surface, the tab scrolling under it (every tab's
  but Home's with a hairline under it, a tab's tools as icons before Close: Feedback's Filter and Search, the Help center's Ask AI, where there's an assistant, and Search), the tabs with icons at the bottom (the open one in the accent, its label medium, its icon on a light wash of it: 14% in light mode, 18% in dark; a long label wraps, a single long word hyphenated, never cut) and "Powered by tuti"
  under them. While one item is open (an article or API operation, an update, a post), a collection or a conversation in Messages, the tabs are hidden.
  A collection opened in the Help center has the shared header (`WidgetBar`: ‹ to Help or the collection it's in, its
  name, the screen's heading (a long one wraps, never cut), ×), then its description alone (13px, muted; no icon, and its name not said again) over
  a hairline, its articles as rows (13px, a chevron; the Help center's row) and the collections in it; no search box. An update
  has the shared header (`WidgetBar`) titled Updates: ‹ to Updates (to Home when opened from Home's card, which marks it seen when no earlier announcement is unread), ↗ (its portal page in a new tab) and ×; its cover is
  capped at 192px tall (cropped), so its title and text show under it. Its reactions float in a capsule pinned to the
  panel's bottom, the text fading under it, till the reader reaches the entry's end, where it sits above the comments (the
  scroller's bottom padding keeps a focused link clear of the capsule and its fade). An article (or an API operation, or "Article not found")
  has the shared header (`WidgetBar`, below) titled Help: ‹, the title, ↗ (its help center page in a new tab) and ×. Back goes
  where it was opened from, named for a screen reader after it: the collection (its name in the team's language), the
  search results, the Help center's list (from a link in another article too), Home, or the conversation whose AI
  answer cited it. Its body starts with the title (18px), then one muted 13px line (`text-xs`): the writer's face (a 22px picture
  or initial, never their name; only while they're on the team and only where the panel shows the team's faces, i.e.
  it has Messages, `panelMessages`: without, no face, and the date stands alone) and "Updated <when>" (relative, `updatedWhen`), the date
  only by the portal page's rule (changes went live after it was published) and while the team shows the Last updated
  date; a hairline under that line. The article's text, and an API operation's description, are in the compact style (Type
  scale; on the portal they're in the reading style), its numbered steps keeping their circles. The floating panel widens for one item
  but a post (400px to 560px, and as tall as the window allows): wider with a slight overshoot (width 380ms
  `cubic-bezier(.34,1.4,.64,1)`), narrower in 280ms `cubic-bezier(.32,.72,0,1)`, its height in 320ms on that curve;
  no motion for visitors who ask for less. A new post is its own
  screen too (`new` in the panel's address, no tabs), and so is a new message (`new` on Messages, from Home's card or
  Messages' New message: the shared header (WidgetBar: ‹, "New message" and ×), "What can we help you with?" at the top
  with the team's small faces beside when they usually reply, the box docked at its bottom with the focus in it; signed
  out, Send swaps the box for one email field ("Where should we reply?", their browser's address filled in), which sends
  it, and a small sign-in line sits under it; Back to the list puts it on New message; once sent, the
  conversation in Messages). A conversation in Messages has the shared header in place of the tab's too (`WidgetBar`: ‹ to
  the list, "Messages", ×; from the list, a sent new message or its address), its subject under it and the reply box
  docked at the bottom. A new post: the shared header (`WidgetBar`: ‹ Back to the list it came from, the
  board's own words for posting or "New idea", ×), then a one-line title over the details filling the panel (written in the compact style, Type scale), no boxes
  (the board's placeholders, else "What's on your mind?" for the details), the similar posts under the title, and one
  row under a hairline at the bottom: the boards as outlined pills, the picked one in the accent (with more than one; picking another keeps what's typed) and
  Post (the board's own words) on the right. Signed out, the title alone over that row, its button "Sign in to post" (a new tab,
  coming back with the title); the post lands on the list. A post
   opens in the panel too (`post` in its address, no tabs), as its portal page tightened: its own header in place of the
   tab's (`WidgetBar`, on the panel's surface with a hairline under it, pinned over its comments too): a ‹ icon Back to
   the list it came from (board and order kept), a short title (the board's own words for posting, "Report a bug",
   else "Request"), ↗ (its portal page in a new tab, an icon with a tooltip) and ×, at the tab header's own height, title size
   (16px semibold) and icon colour (full ink), so Close stays put as a screen opens; every screen under a tab has that header, each with a title. Then, in the panel's own type (smaller than its portal page's), its status as its
   colour's dot and its name in that colour (`StatusDotLabel`) over its title (16px) beside the list's vote box
   (`VoteButton`'s `compact`), who posted it and when (a 20px face), its text (images no taller than 320px), then its
   comments (24px faces; the team's plain, its Team badge saying so), everything but the title, its text, comments' text and the box at 13px
   (`text-xs`; the mock's 11–12.5px raised to it; its text, comments' text and the box in the compact style, Type scale), under their count (`WIDGET_LABEL`; not its status changes, which stay on its portal page), "No comments
   yet." with none, and the comment box docked at the bottom over them: one line with an arrow inside until it's in use
   (then its formatting row; a first-time guest's name and email under it). Signed out where guests can't comment,
   sending asks them to sign in (a new tab) under the box, what they wrote kept. The panel takes the portal's look (its tokens, by `data-portal-look` on its `<main>`, so the `portal:`
  variant and the divider reach it, but not the page-level rules: the scrollbar's room, the header's scroll padding) and
  the project's fonts (else Inter). Each tab is one white panel (`card`) of rows: hairlines between rows (`divide-y`,
  `WIDGET_ROW`: a muted hover reaching a little past them, its chevron nudging 3px right; any row or card with a hover opts in with `widget-hover`), group labels 13px muted sentence case (`WIDGET_LABEL`), a
  row's icon on a neutral tile (`WIDGET_TILE`; the Help center's collections in the project's tint), no card around a list or a link; the accent only on the
  launcher, the tab's one primary (Post, New message), the Help center's collection tiles, links and a vote cast. Buttons, vote boxes and tabs shrink a little while held (`scale(.97)`, a small icon button `.92`, a row or card that is one link `.98`, keeping its hit area while held; globals.css, nothing under reduced motion); the open tab's pill slides to the tab picked. Vote boxes are the portal's (`VoteButton`'s
  `compact` shape, 42×48 with the `--radius` corners: a grey fill, cast the soft tint and ring); secondaries grey fills; the docs tabs the portal's
  pills. Feedback: each idea a row (the whole row its link, 10px round, a muted hover; hairlines between rows that give
  way to a hovered one; the text 14px from the panel's edges), the widget's form of the row the approved mock gives the
  board, the widget and the inbox (the board's with one line of its text, the widget's none, the inbox's no text and no
  meta line, as Home's Trending and In progress; the board and the inbox move to it in their own PRs): its status where it says something (icon and coloured name, 13px semibold; Mine shows every one), the title
  (14px semibold, wrapping), then a 13px muted line: the author's face (16px, `PortalAvatar`), their name in semibold,
  how long ago, narrow (`timeAgo`'s `narrow`: "3w ago") and " · N comments" (left out with none); no line of its text,
  and never its board. The vote box (`compact`, 42×48, 14px) on the right, centred. The header's Filter opens the filters' row atop the list (the focus on its first pill), as Search its field: the board (of several), the status and
  the order as 28px pills (13px medium, outlined), each with its own menu, the ones set in the accent (its soft tint, its text semibold and a border in it, as a new post's board pills). The board's menu has
  each board's count; the status's "Not done yet" (what the list shows unless asked) and each status with ideas, its icon in its colour and its count (the board shown's, as the boards' counts are the status shown's;
  `status` in the address, as the portal's; one without ideas says "No posts with this status yet"); the order's Trending, Top, New, and Mine for someone with ideas here (Mine lists every status: picking it takes the status off, its pill reading "Every idea", off). A new idea posted from a list on one status comes back to the list off that status, so it's on it.
  The row shows whenever a filter is set (Home's In progress "See all" opens Feedback on that status), so a filtered list says how, and goes as the last one is taken off (the focus to Filter); opened by Filter, none set, it stays until one is or Filter closes it. Filter again closes it and takes every filter off, as Search does its words. While any is set, Filter has a dot in the accent (8px, at its top right, ringed in the header's colour), there with the row scrolled away.
  With too little room the board's name is cut short first (down to 4rem; its menu has it whole), then the pills wrap, none hidden. Its Search opens a field atop the list
  ("Search ideas", `q` in the address, Escape closing it), and the tab's one action floats over the list's foot as a
  36px pill: on one board, in that board's own words ("Share an idea" where it has none); on All boards, "Share an idea",
  opening the first board's form, where the board pills pick another. A search's live count says "50+" past the list's first page. Home is
  the exception: all on the page's colour (`background`), only its header fixed (the portal's logo, else a square of the
  name's first letter, and the name; Close), the greeting ("Hi <first name>" for someone the page signs in) over the muted
  heading scrolling with the stacked white cards (`shadow-card`, `ring-card-edge`) under it: "Send us a message" (when they
  usually reply at 12px, the team's faces, and what looks like a message box, 8px corners, "Write a message…" at 12px, a plain muted arrow on the right; the whole card one
  link to a new message's screen), "Search for help" (no second line, 8px over a box like the message card's, "Ask a
  question…" with a plain muted magnifier on the right, the two boxes the same height, 34px; it opens Help with its search focused,
  which shows a spinner in the box and skeleton rows while results load; the three most-read articles as rows under it at 12px, no hairlines, each led by a muted article icon, no chevron), "Share feedback" (one row: its tile, name and chevron),
  each card's rows reaching its edges so a hover fills it to its rounded corners, the latest
  update (a card headed as Trending's: "Latest update", "2 new" when some are unread, and "See all", opening Updates; then its
  cover inset 16px with rounded corners, its date with "New" while it's unread, and its title, opening it in the panel), where Feedback is on "Trending" and "In progress" (each a card headed by its name and
  "See all", opening Feedback, of up to three of the posts Feedback shows them as the row's compact form: the status over
  the title and the inbox's smaller vote box on the right, never drawn as voted, no text, meta line or board; each opening
  in the panel with Back to Home; a section with none left out), and on every Home "Your ideas" for someone signed in (the same card and rows, the status and when it got there over the title; "See all" opening Feedback's Mine) and the
  quick links.
  The Help center: the collections as one unlabelled list right under the header, no search box until the header's Search
  opens one atop the list (36px, 10px round, "Search…" in 13px, as Feedback's; the caret in it, results as they type, Enter
  searching at `q` in the address; Search again, or Escape in it, closes it (not the panel), what was typed gone and the docs back; open as the tab opens
  at a search's address and from Home's search card, `focus=search`; without the page's script Search is a link to that
  address). The list (12px under the box while it's open and nothing is between them; as UserJot's: a 32px tile (8px round) in the project's tint with the icon in its colour, a book where a collection
  has none, so every row lines up; the name 15px semibold, the article count as a bare muted 13px number and a chevron;
  54px rows inset 8px from the box's edges; hairlines inset under the text, a soft
  background on hover and keyboard focus; the description only for screen readers), "Popular articles" and "More articles" as the
  portal's article rows; a reader who may read none sees "No articles yet" with Ask AI and Send us a message.
  The assistant (Ask AI, Messages' AI first, `Tuti.open({ ask })`) takes the panel with a screen's header (`WidgetBar`'s
  row, drawn in its sheet): ‹ back to the tab under it (the conversation kept for when it's opened again), "Assistant",
  the trash (Clear the conversation, off while there's nothing to clear) and ×, the widget's own as on every screen.
  Escape closes the assistant alone first, as a dialog.
  Updates (the changelog's tab, between Feedback and Help center) has the tab's header (as the Help center's) and the
  panel's surface: every update, newest first, as one card each, Home's gap between them (its cover edge to edge, 120px
  tall, where it has one; then its short date ("9 Dec 2026") and "New" as a pill in the project's tint while it's unread,
  a sample one's Sample label, the title 15px bold, two muted 13px lines and its reactions as small hairline pills on the
  card's colour, the emoji in full colour and a reaction of yours in the accent's tint; the whole card opens it in the
  panel, the reactions above that); covers below the first load as they scroll near; no tags. With none, "No updates yet".
  It grows out of the launcher's corner as it opens (a sidebar slides in from
  its edge; the first time, once its page has loaded, half a second at most, so it
  never grows in empty) and shrinks back as it closes; with reduced motion it just appears.
  Light or dark as the portal's default theme says (Settings → Branding; by default the visitor's
  device), unless the site picks one (`data-theme`, or `Tuti.setTheme` later), which every panel takes,
  from its first paint, and the button unless it has its own colour (Settings → Widget).
  On screens up to 640px wide the floating panel takes the whole screen, over the
  launcher, kept clear of the phone's status bar and home indicator, and slides up.
  A new announcement's popup (Settings → Changelog) is a card above the launcher, on its side, 300px wide (the screen less
  20px each side on a phone, never over the button; with the launcher hidden, the page's own button, in its corner, 20px
  from the edge): cover, title, two muted lines, a row of reactions, Read more as a
  pill in the launcher's colours and a round Close on it, in the panel's light or dark; it fades up and never takes focus.
  Its reactions are Updates' pills: hairlines on the card's colour, the emoji in full colour, a count once it's above
  zero, one of yours in the accent's tint with an edge in it. Signed out, the counts at full strength on pills that
  can't be pressed ("Sign in to react"); on the portal's own pages, no row (its readers react on the entry's page).
  Messages has the tab's header on the panel's surface (as the Help center's) and is a list, newest first: each
  conversation a row with the face and name of who last answered (a teammate, "AI", or the project's name while nobody
  has) and when on one line, its latest line ("You:" before theirs; a new reply's in medium weight with the unread dot, read as
  "New reply"), then "Closed", "Replied" or "Waiting for a reply", hairlines between rows; and a floating "New message"
  pill (as Feedback's) over its bottom. With none yet, "No messages yet" in the middle and the pill, never a form;
  signed out, the small "Sign in to see your past conversations" line under it. While it loads,
  a skeleton of that list, never "Loading…" (screen readers are told), and if it
  can't load, the error with Try again.
  A conversation in Messages opens at its newest message, its reply box at the
  bottom of the panel as the messages scroll under it.
- Both layouts stack page sections with `gap-6`; don't add margins between them.

## Components

Use these instead of hand-rolling layout:

- **`PageActions`** (`children`, `more`, `pinned`): a page's actions in the app (a pane header's, Changelog's editor).
  On phones they're a "More actions" menu from the top bar; a page whose
  every visit needs them keeps them in reach. Inbox conversations keep Close, More actions and details in their pane header;
  Assign and Snooze are in the details card or sheet. An editor whose
  main action must stay in reach (Save and Publish) pins them (`pinned`): to a
  bar at the bottom of the screen on phones, the menu keeping `more`, and in its pane header from tablet width up;
  the bar steps aside while text is being typed (the keyboard is up then).
  Where Tuti's own chat launcher shows in the app (its cloud), what's held at the
  bottom of the screen keeps its buttons clear of the launcher's corner
  (`launcher:`): a bar (that one, Code changes' Approve) stops them left of it, a
  row more if they need it. The launcher isn't in the Inbox or on Settings' pages with a preview (`AppWidget`), so
  the Inbox's reply box needs no room for it.
  It assumes the launcher at the bottom right, where Tuti's help project keeps it:
  moved to the left (Settings → Widget), `launcher:` would need its side too.
- **`BackLink`**: "← Feedback" above a portal detail page's header (`PortalPageHeader`'s `back`); in the app the way back
  is `PaneHeader`'s `back` (a post's: "All posts", its newer and older post as ‹ ›
  among the header's actions, away from the title).
- **A post's page** (the team's): its header and text in one column (up to 48rem, the page the whole width), its
  sidebar beside it from the top with a line on its left (a landmark named "Properties"): icon + label rows with no
  heading over them, each naming itself, whose values are quiet selects (`QUIET_TRIGGER`: no border until hover, the
  chevron on hover; Tags its tags as neutral chips, each with its ×, and "Add tag": the project's tags ticked in a
  popover, filtered as it's typed, "Create “…”" for a new name), then Voters (their faces, three by name, "N more"; their count for screen readers only, since the
  meta line shows it), what shipped it, its changelog entries (Draft/Published badges), posts like it. The meta line under the
  title: number · author · age · "▲ N votes". No description shows nothing in its place, and a post with nothing on it yet shows the
  reply box alone. Its status changes read as sentences ("Olive Owner moved it to [In
  progress] · 11 people emailed · 2 days ago"). The team's reply box picks "Reply | Internal note" above it (tinted in
  the highlight colour for a note), Email voters at its left, the button at its right. Team replies and notes: a 3px
  line down the left and a light tint (green, the highlight's); every comment inset by that line, so the avatars
  keep one column. On phones the properties are a card folded to one line (status, owner, ETA) over the post, the
  rest of the sidebar after the comments (in a post's pane under 48rem wide: a tablet). Feedback's menu shows beside
  it only from 76rem of the shell, so on a laptop the pane has room for both columns.
- **The team's roadmap**: no column fill (the cards make the lanes), each column's header its status's icon (the
  one Feedback's groups use, `StatusIcon`), its name and count, and only Completed's "Last 90 days" beside them, so
  every column's cards start level; cards: board, the vote pill and "⋯" (status menu) on top, a 16px
  title, two lines of the post, then the owner and ETA when there are. On phones one column at a time, picked from a
  segmented row with counts. A card dropped (or moved from its menu) where its people are emailed asks first: "Mark
  “<title>” in progress?", "This emails up to N people who asked for it that it's in progress."; one that emails
  nobody goes at once. Completed always asks, saying "Nobody is emailed." when it doesn't.
- **`ItemList` + `ItemRow`** (`leading`, `title`, `badges`, `meta`, `actions`):
  every list of things (posts, boards, team, invites, suggestions), usually in
  a `Card`. Titles wrap, never get cut off.
  - A list is read first: a row shows values, changed on click (a badge that
    opens a menu, like `PostStatusMenu`), in a preview pane or in bulk; no
    form controls (selects, checkboxes for settings) in rows, on phones too.
    Settings → Team is the exception: a role is a dropdown on its row, for whoever may change it (a badge
    for everyone else), saved as it's picked. So is Settings → Workflows: a workflow's on/off switch is on its row,
    saved as it's turned, as each one is a setting of its own.
  - A list that's triaged (Feedback) opens a row in a pane beside it, the whole
    width: `?post=<number>` in the address (shareable, Back works), the list
    left as it was, the open row highlighted out to its list's edges
    (`ItemRow selected`). The pane holds what triage needs (description, in the compact style, properties,
    voters, a reply) and "Open full page" for the rest; J and K step through
    the list in it, Esc closes it (`pageShortcut`: not while typing, nor with a
    dialog or menu open). On a phone the pane takes the list's place, its
    arrow back to the list.
  - Rows can be picked (a checkbox in the row's left padding, "Select <title>", shown on the row's hover or
    focus and on every row once one is picked; phones change posts one at a time; the Inbox's rows take it in the
    avatar's place, shown on hover or focus and while picked, and where there's no hover a tap on the avatar picks
    the row and every row shows its box once one is; Shift+click picks or unpicks the rows between it and the box
    last ticked; opening a conversation keeps the picks (the Inbox's layout holds them, so leaving the Inbox lets them go); its bar is two rows in the title row's 60px, so its buttons are
    the picked mock's 26px) for what's
    done to many at once, each tinted green while it is (`ItemRow picked`; more
    strongly when it's also the open one; on any highlighted row the meta line
    is `text-foreground/70`, as the grey falls under 4.5:1 there); a
    bar in the filters' place says how many and offers it (Feedback: Set
    status, Move to board, Merge…, Clear). On Feedback it covers the pane header's first row (its title, search
    and Filters `invisible` under it; the pills' own row under it stays), so the list doesn't move. In a
    narrow list column (a phone, or a post open beside it; a container query on
    the column, not the window) it stays one row with shorter words (Status,
    Board, an × for Clear; the full names for screen readers); narrower still,
    the count stays whole and the actions scroll sideways, faded at the end
    that has more; a mouse's wheel scrolls them, and a button tabbed to comes
    clear of the fade (`showMore`, `FADE_AT_MORE`, `wheelSideways`,
    `focusClearOfFade`, as the portal's parts). The bar's buttons
    keep focus while an action runs (`focusableWhenDisabled`); when the bar goes
    away (the action done, Clear), focus moves to the first filter (Feedback: its Filters button, once its
    transitions are done: `invisible` takes `visibility` with them, and a hidden button can't take focus). Each is done as it is
    for one; what fails is said, the rest still go. What emails people
    (Completed, and Planned or In progress moving forward) or can't be undone (Merge) asks first, naming how many.
  - Feedback's rows (`PickedRow`), the same at every width: the votes in a small bordered box (`VoteBox`); the
    title (17px semibold), a line of the post, then who · board · when · comments, then its tags as neutral chips by name (`Badge` secondary; no dot before them, which a wrap would strand) (the board in sentence case; on phones
    a line of its own over the title instead; none when the list is one board's, as its title says it);
    at the right the owner's face (tablet width up) and the status menu, a quiet "⋯" (`PostStatusMenu
    badge={false}`): the tab says the status, and All, when it mixes them, is grouped under each status (its dot,
    name as its tab's, Open's "Needs triage", and count) in the tabs' order. A post held for approval is listed only on
    Awaiting approval (the first pill, there while some are held), Approve and Reject (asking first) in place of the
    status menu; Approve shows the label from tablet width up, both an icon alone on phones. Where no tab or group heading names the status (Possible duplicates, a tab
    only while there are some; All while it isn't grouped: one status, or more to load) the pill opens the menu, each
    status's group an `ItemGroup`. The list's pane header is its one toolbar (the job is triage: nothing else between
    the statuses and the rows): the view's name as its title, a round search field, one round "Filters" button (a
    popover with Board, Voters and the sort; how many are set on it) and New post; the status pills (`FilterPills`,
    scrolling sideways when short of room) a row of their own under it at every width (`PaneHeader filtersBelow`:
    six or seven don't fit beside the search, as Code changes' and Docs' views). At the row's end, once the project has tags, a Tags pill (`TagFilter`): a menu ticking tags (posts with any; up to
    50), "Clear", kept in `?tags=`; it reads "Tags N", or the one tag's name. The same with a post open or not, so the list
    never moves as one opens. Feedback's menu (`FeedbackMenu`, a `SectionPane`) beside it has the views (All posts,
    Roadmap), the boards (then All boards, Feedback → Boards, which links to Settings → Boards & tags) and Possible duplicates, with counts; no statuses (the pills
    filter by them, with a board too: on a status's tab All posts, or the board, is the link marked; on Awaiting approval none); with a post open it shows only where there's room for three panes (80rem of the shell).
  - A post's vote count, first in its row, has the vote arrow over it (and
    "votes" for screen readers), so it doesn't read as a bare number (`VoteCount`, `VoteBox`).
  - Compact actions (a badge, one or two small buttons) stay on the right.
  - Pickers or several buttons → `wideActions`: on phones they move under the
    title and share the row width. Give select triggers `w-full sm:w-…`.
  - What waits on the team across several kinds of thing is Home's urgency rail (below): a lane per kind of urgency, and
    in its Next and Later lanes one row a kind (its icon, "<count> <what>", the first few titles as a muted line, and a
    link to its list), not a row per item. On the team's post page a held comment is marked "Awaiting approval" with
    Approve and Reject under it, and no Reply, Like or Pin until approved.
  - A card or a pane's section listing several kinds of thing that aren't one queue (a pull request's activity page's
    Help center and Feedback) groups them by kind: each a group label, its rows, and a link to that kind's list where
    it shows only some; no kind badge per row.
- A list compared across columns is a table, in a `Card` on a page or straight on its pane (Users' People and
  Companies, the pane's whole width): its headings
  sort it (a link each, `aria-sort` on the one in use, the most first; a rate whose low end is what needs the team,
  Reporting's Articles' Found it helpful, the least first and marked ascending), and on
  phones it keeps who and the column that matters most (Last seen), the rest
  from tablet width up (Users' phone row: name, email, then "company · seen …", with no header row, so no sort links
  sit unseen in the tab order). Which properties it shows is the team's pick
  (Columns), kept for everyone.
- **`EmptyState`**: what a list shows when it's empty. Say what's missing and
  what to do next; add an `action` when there's an obvious one.
- **`Card`** with `CardHeader`/`CardTitle`/`CardDescription`: a settings section
  or form. One topic per card.
- **`RichEditor bare`**: long writing (docs articles, changelog entries, new
  posts) is written as it's published, without a box; the title above it is a
  borderless `BARE_TITLE` input set like the published heading. A docs article's text is in the reading style
  (`article-text`: 16px, the reading grey, its callouts, code and steps), with no sizes of its own. Docs articles
  keep a pinned formatting row; changelog entries and posts have no toolbar.
  All keep the selection bar, Ctrl/⌘+K for a link, and the block menu that typing
  / at the start of a line opens (the empty line being written says so). Articles'
  and changelog entries' selection bars have Ask AI on selected text, where the
  server has AI (`askAi`, `AskAi` in `components/ask-ai.tsx`).
  Comments keep the boxed editor with its toolbar.
- **`CopyField`**: a value the team pastes elsewhere (a script tag, a rule)
  in a muted box with "Copy", never bare code.
- **Setup steps** (`SetupSteps`, `SetupStep` in `components/dns-setup.tsx`): a
  setup the team goes through in order (a custom domain, their own email
  address) as steps down a line, each done (a green tick), current (a ring,
  `aria-current="step"`) or still to come (muted, saying what it'll ask). A done
  step shows what was given (`SetupValue`); a step's status sits beside its
  title, its shortcuts (`aside`) at its right (under it on phones). What a step waits for is a `WaitingNotice` (highlight colour).
- **`DnsRecords`**: DNS records to add, as a provider's form asks for them: a
  table of type, name, content, TTL and, where Tuti checks it, each record's
  status (`DnsStatusPill`: Verified green, Pending beak-orange, Failed red). Each
  name and content is selectable text with its own Copy button (copying is
  blocked over plain HTTP, so self-hosters select it), named for its record. On
  phones each record is a block, its parts labelled. `CopyRows` is the same for labelled values that aren't
  records. Paths a site forwards (Sub-folder's rules) are one line each, path → address, with Copy on the address
  only: the path is the team's own, a word or two.
- **`ColorField`**: a colour is the browser's swatch with its hex beside it,
  kept in step, so a brand colour can be typed exactly.
- shadcn/ui primitives (Base UI) in `components/ui/*`. For navigation styled
  as a button use `<Link className={buttonVariants(...)}>`, not
  `<Button render={<Link />}>` (that adds `role="button"`).

### Panes (how the admin is built)

Every admin page shares one layout: the sidebar and the page on the shell's canvas (the sidebar's colour, no line
between them), the page made of white panes 8px apart. `/app/design/panes` shows them together, at desktop and phone
widths, in light and dark (in development only).

- **`PaneLayout`**, **`Pane`**, **`PaneBody`** (`components/pane.tsx`): a row of panes (the shell gives it the whole
  width), one white panel (`rounded-2xl`, ~14px corners, a `border` ring, nothing scrolling past its edge), and what scrolls in it.
  No card inside a card: a pane's lists and row cards sit on the pane. Two exceptions, both data to read at a glance: `StatStrip`, and Reporting's charts and tables, each its own bordered section on the report's pane.
  A pane body scrolls in place of the window, so it keeps its place on each URL for Back and Forward; one whose own
  links replace its list (Users' pages, sorts, searches) starts at the top on a new URL (`resetOnNavigate`).
- **`PaneHeader`** (`title`, `back`, `description`, `filters`, `filtersBelow`, `actions`, `level`, `titleInForm`): a pane's one-row header, 60px, a line
  under it. Where the window scrolls the page rather than the pane (under 48rem of the shell, from a 48rem
  window, at least 40rem tall) it sticks to the top (`STICKY_PANE_HEADER`). The title in the heading font at 20px; with `back`, "All posts ›" before it (the title then in body
  type), and on phones "‹ All posts" alone, the title for screen readers. `description` follows the title from 56rem
  of the shell up ("· Your project's name…"). `filters` are pills after the title, on phones a row of their own under
  it; with `filtersBelow` that row at every width (pills too many to share the row with the actions: Feedback's
  statuses), the header then taller than 60px. `actions` at the right end: round icon buttons (`outline`, `icon-sm`, with an `aria-label`) and at most one
  primary button. Its title is the page's `h1`; `level={2}` on a list's pane while the open item beside it has
  the page's heading (Code changes' list, the Inbox's), so a page has one `h1`.
  An editor whose title field shows the title (a changelog entry) sets `titleInForm`: the heading is for screen
  readers at every width, the way back "‹ All entries" alone, and the phone's top bar never names the page (the title
  shows once, the one to edit).
- **`SectionPane`**, **`SectionGroup`**, **`SectionLink`**: an area's own menu (Feedback's views and boards;
  Settings' pages): a 248px pane titled by the area, its actions (search, +) beside the title; groups under
  a quiet sentence-case label (13px, muted; never capitals); each link an icon or a colour dot, its title and a count.
  The open one is a neutral fill (`accent`), so a page shows one green, its primary action. On phones the pane is
  hidden and the pane header's menu button opens it as a drawer from the left, with a Close; it closes as the URL
  changes or the shell gets wide enough to show the pane beside the page. One link is open, the one the URL is on (views in the query
  string too), or the section the page is in (`currentIs="true"`, `aria-current="true"`, not the page: Feedback's All
  posts or board on a status's tab, the Inbox's view with a conversation open); the pane finds its links in its children, so a client component that renders SectionLinks hides them
  (pass them as elements, or give them `active`).
  Settings' is `paper`, the redesign's menu column: on the canvas, not a panel (264px; 248px while the app is under 80rem wide, so Portal settings keep their preview), titled "Settings" in the serif at
  30px, its groups under `accent-label`s, its links words alone (14px, muted), the open one the page's white with a faint
  shadow, lifted off the canvas; its page is a sheet (`SettingsPane`: `rounded-3xl`, ~18px corners, a soft shadow) with its group over
  its title (`PaperPaneHeader`: the title in the serif at 28px on one line, its line 14px muted under it; as the page
  scrolls it shrinks with it, step by step, to one row, the title at 20px and the Save), its cards in an 800px column centred in the sheet, the header's row
  lined up with it. The drawer on phones is the canvas too.
- **`FilterPills`** (`pillClass` for a pill that isn't a link): a page's views as rounded pills with counts, the open
  one filled; one row that scrolls sideways when it doesn't fit (`useScrollingRow`). A portal board's sorts wrap below
  `lg` instead (`className`).
- **`ItemGroup`**: a list's group (posts by status): a tinted (`muted`) bar with its icon, title and count that folds
  what's under it.
- **`SettingsCard`** (`title`, `count`, `info`, `action`) + **`SettingRow`** (`label`, `description`, `info`, `htmlFor`,
  `inline`): settings as one card of rows (12px corners), the card's title an `accent-label` over it, no line between
  cards, just a 40px gap; each row's label 15px semibold, its line 13px muted, a faint fill on hover; the label on
  the left, the control on the right. In a card under 34rem wide
  the control goes under them at the card's width; `inline` keeps a short control (a switch, a button) on the right.
  **Settings rows**, the rules every settings page follows:
  - A setting is one row. Under its label, at most one short line; a label that says it needs none. What takes longer
    to explain goes in `info` (an ⓘ beside the label, opening on hover or a press) or behind a link ("See
    details", "Show example"). No intro paragraphs, and no card title repeating the page's title or a field's label.
  - Don't overtell. Leave out text that says what the title, the label, the icon or the layout already shows, what
    opening the thing shows (a workflow's row is its name alone, no line on what's in its editor), or what someone needs to know once, not each
    visit. A line earns its place only if most people need it most times they look; the rest goes behind an ⓘ, in
    the help center, or nowhere. When unsure, cut it.
  - A page that connects the team's own code to Tuti (Access & sign-in's single sign-on): the round trip it makes is behind the switch's
    ⓘ, and a card gives a prompt for the team's coding agent with Copy (no secret in it) and the code as the other
    tab. The rows to fill in by hand follow.
  - A prompt for the team's coding agent (Single sign-on, Sub-folder) is an `AgentPrompt`: "Paste into your coding
    agent.", with "It will:" and two or three short steps only where the page doesn't already say them (Sub-folder),
    Copy prompt, and the full text only behind "Show full prompt". It's the first tab; doing it by hand (code, rules)
    is the other.
  - Under the page's title, a line on what the page decides (`SettingsPane`'s `description`) only where the title
    and what's on the page don't already say it (Workflows' rail of stops says it: no line). A page with a preview (`PortalSettingsPane`) keeps its title to one line, as its scroll padding allows
    for. A rule someone may need goes behind an ⓘ on its card or row, or in the help center.
  - A product's first page (Feedback › General) opens on its status (`ProductStatus`: a soft green card, "<Product> is
    on" after a green dot, one line on what that means), then "Set up" (`SetupSteps`): a few steps as rows, "N of M
    done" at the title's right, a done one saying Done after a tick, the rest a small outline button to where it's done.
  - One Save: "Save changes" in the pane's header, there once the page has a form (`useCustomizeForm`), enabled once
    something differs. A switch that acts alone saves at once. A page's tool that opens a dialog and changes nothing
    (the spam filter's Test a message) is an outline button left of it, not a row of its own under the cards; on a phone
    its icon alone (as the changelog's New entry), so the title isn't cut. A page that edits one thing with a name and
    an On (a workflow) has no row for them: the name is the title, edited in place (`SettingsPane`'s `field`, its error
    under the header's row), and On is a switch left of Save changes, its word hidden on a phone.
  - A choice of two to five short options is a `Segmented` (`components/ui/segmented.tsx`); more, or long ones, a
    `Select`. No radios with a sentence each, no native `<select>`. A choice that saves as it's picked and changes
    who can see something (Access's Public or Private) stays a `Select`: in a `Segmented`, an arrow key would pick it.
    A list's rows that each hold the choice beside other things (User data's property format, beside the key and a
    currency) use a `Select` whatever the count, so they fit a phone.
  - A choice that is best seen, not named (cover designs), is a grid of pictures, one radio each with its name under
    it, in one `SettingBlock`: two a row on phones, three wider, and one muted line under it at most. An upload that
    makes one of the choices (Changelog's Your background) is a tile of its own in the grid until it holds an image,
    then that choice, with Replace and × under its name.
  - A list (people, groups, keys, webhooks; redirects' two fields are one line in their card, as are
    the block rules' field and matcher selects and value on Inbox › Spam filter's Block rules card, which wrap to two lines on a phone;
    its Allowed list takes no new entries, its rows only Remove under ⋯) has its count beside the
    card's title (`count`), its "Add"
    button at the title's right (`action`) opening a dialog, and each row's actions under one ⋯ menu. An empty list
    is one muted line in the card, not an `EmptyState`. A page that is one list has no card title, which would
    repeat the page's, and so no count: its "New" button is in the pane's header (`SettingsPane`'s `actions`).
    What can't be done says why when it's tried, not in a line that's always there (Team's "Leave project"
    for the only owner). Inbox › Email's Domains and Senders are the exception, as their approved design has it: each
    card's first row is its title alone ("Add domain" beside Domains'), no line. Each domain's state is on its row,
    with "View DNS records" beside it while it waits or needs a fix, and its other actions under ⋯; with none, the first
    row alone. Each sender is a row with who it comes from and Edit, which opens the row in place: "Use default" or
    "Custom sender", then its name, the address before the @ and its domain, a "From:" line, Cancel and Save.
  - A page that shows an order things happen in (Workflows' path) is a rail of stops instead of cards: each stop a dot
    on a line (grey for a built-in step, "Edit" or "Open" to its settings' page (the spam filter's, its rules counted
    beside its name; Tuti AI's); green with a ring where the team's own go,
    "Add" dashed at its right; filled for the end), its name as the heading with an ⓘ saying what it does, at most a
    few words of status beside it, and what it holds as rows in one card under it. An empty stop shows no line and no
    count: the rail going on says it, and screen readers hear "No workflows".
  - The spam filter's Test a message form (in its dialog) is a form of its own, not rows, so the whole email fits a short
    dialog: a tinted "Picked from …" row with Change, then muted labels above their fields, From and To side by side from
    34rem and Subject full width, the Message box, and under them a bar with the result ("Spam detected" or "Goes to
    Inbox", why under it) and Test (under the result on a phone). The email scrolls on its own above the bar.
  - A workflow's editor (Settings → Workflows → a workflow) is a form of its own, not rows: its name is the
    title and On is beside Save changes (One Save), When a full-width select under its title (the trigger's hint behind the ⓘ), If a `Segmented` (Everyone,
    Conditions; Everyone keeps what it cleared until the page is left, as an arrow key picks it) over one line per
    condition (what it reads, how, the group or text, ×: the value under the two selects on a phone), Then its actions
    numbered in the order they run, each its name, one line and ×, with a full-width dashed "Add action" at the card's
    foot rather than at its title (Add condition dashed too). The approved mockup put the titles inside the cards, an action in
    a box of its own and green dots by the titles: here titles stay above the cards, actions are rows, and no dots.
  - An upload is its thumbnail and an Upload button on the row; what files it takes is said when one is refused.
  - A number carries its unit in the field ("25 people").
- **A pane of one form or settings** (New project, the first Welcome): one `Pane` with its
  `PaneHeader`, the body centred in it, max-w-2xl for a form's card. Account is a `SettingsPane`, in Settings' look.
- **The first run** (Setup, right after "Create project"): one `Pane`, "Set up" and Skip setup in its header; one
  question a screen on the left (a bar per step, this one and those before it in primary, "Step 1 of 3" to screen
  readers; the question as a large heading, 32px, 24px on phones; no card), and beside it, from 61rem of the shell,
  the project's portal live in Portal settings' frame (`PortalPreview`); with less room the frame comes under the question
  (above it on "Make it yours", whose logo and colour it shows as they're picked).
  Tuti's own chat launcher stays off it, as off Portal settings' pages: the frame shows the project's widget.
- **Home** (the urgency rail, docs/plan.md HR1): one `Pane`, "Home" in its header; at its right, while setup has steps
  left and at least half are done or skipped, a small ring with "Setup 7/10" (opening the steps) and the next step's
  button (not on phones); else, while nobody waits for a reply but something else does, "✓ No replies waiting". Then one
  centred column (940px) of lanes on a rail: a 150px column with each lane's label and a round 34px icon on a vertical
  hairline, and the lane's content beside it, the lanes after the first under a hairline. In order, each only while it
  has something: Reply (lime icon: "N customers waiting" with the count marked in lime, Open inbox; the conversations
  waiting under a week a row each, how long in bold, the longest first, with Reply; those waiting longer one row,
  its time in red, with Open oldest; people only: under them, mail from services as one row on a muted panel, "Likely
  automated · N" semibold, its senders muted under it, "Paybox 3 · Deployly 2 · Mailhub 1", with an outlined Check emails;
  in Later when no person waits), Triage (a burst of reports about one problem, docs/plan.md HR2: "5 reports about
  X in 2 days", "1 new post to triage · 4 possible duplicates" under it, Triage post; then on a muted panel the new
  post's title, semibold with its votes in a chip, and under it, on an indented hairline, the posts that may duplicate
  it with a dot each, two columns from 48rem, five posts at most and then "+N more"), "In 3 hours" (Tuti AI's updates going out by themselves, a row each with Stop as
  a text button and Publish now), Blocked (red icon: merged pull requests paused, "Out of AI credits" in red, Add
  credits), Next (held posts and comments, posts to triage, Tuti AI's updates to review) and Later (possible duplicates,
  "Includes N about X" under them while a Triage lane has some; searches that found nothing), and Setup (while fewer than half the steps are done: the next step, "4 of 10 steps
  done", a bar of a segment a step, View steps and the step's button). The first lane's heading is large (30px, 28px on
  phones) with the page's primary button; the others' 18px with an outline or text button; a Next or Later lane that
  comes first takes its first row as that heading. Nothing waiting: "You're all caught up" (a new project: "Nothing
  here yet", with sample content). Sample content's and an import's notices sit over the lanes. Under them, quieter,
  in the content's column: Trending feedback ("Last 7 days", a "+N votes" chip a post) and Last 30 days (Reports, the
  tiles; on a plan without Reporting one locked line saying what it needs, with See plans). On phones (under 48rem of
  the shell) there's no rail: each lane's label and a 28px icon over it, lanes between hairlines, the first lane's
  button the screen's width, rows wrapping (a conversation's time over its subject).
  Get set up (`SetupSpotlight`), opened from View steps (`?steps`) in the Setup lane, is one card: a title bar ("Get set up", "2 of 10 done", and a bar in two parts, one a
  section, each as wide as its share of the steps), then the steps in a list by section ("Make it yours", "Launch": group
  labels, with "2/6" at the right) beside the step that has the room ("Next up" over its title, its line, its button and
  Skip, its picture). Every step in the list has an 18px circle for its state, with the word for screen readers: done a
  primary disc with a tick, in progress a ring with a turning primary arc (still under reduced motion), skipped a grey
  disc with a dash and "Skipped" at the row's end, the next step a primary ring with a primary centre, to do an empty
  grey ring, stopped (an import that failed) a destructive disc with "!" and "Stopped" at the row's end. An import
  under way, opened, says "In progress" with "View progress" and "Next step"; one that stopped says "Import stopped"
  with "Try again". On phones the picture, the step, a row for an import under way ("Importing your data") while
  another step is shown, then a dot a step and "All steps", which opens the list. Once the first section is done or
  skipped it's one line (a ring with the count, the next step, its button) that opens the rest.
- **`StatStrip`**: a page's numbers in one card, side by side between lines (from 40rem for four, 26rem for up to three); narrower, two tiles to a row. A number
  with `href` opens its list (the whole number, named "Needs reply: 4"); `attention` (people waiting) with the `unread` dot beside it (ringed in the text's colour in light).
- **Pill buttons**: every `Button` in the admin is a pill (`--button-radius`, set while the sidebar's shell is on
  the page: its dialogs and menus too), and inside `data-pill-buttons`. Elsewhere (the portal, marketing) buttons
  keep their corners.
- **The shell**: the sidebar sits on the canvas with no line beside it. A page of the new panes (`PaneLayout`) sits
  on that canvas too, 8px in, the window's height from tablet width up; a page not yet moved keeps its own background.
- **Phone tab bar** (`AppTabBar`): on phones Home, Inbox, Feedback and Code changes sit at the bottom of the screen, each
  with the sidebar's count, and More opens the sidebar as a menu for the rest. A name that wouldn't fit a tab on one line
  shows a short one (Code changes' tab says "Changes"), its full name kept for screen readers. The open part's tab is a raised white
  pill (Feedback on the Roadmap; More on a part without a tab). It shows on a part's lists only: a page of one thing
  (a post, a conversation, an article, a review), a new one, its history and a settings page of its own (Settings'
  (its pages with a preview too), a collection's) have the screen to themselves and their way back, as does a page that pins its actions
  to the bottom. A view inside a list's page (`?view=`) keeps the bar with the page. Docs has none: it has its own
  phone navigation, and its workspace is the window's height, scrolling inside. Tuti's own chat launcher sits above it.

## Responsive rules

- Design for 390px first; nothing may overflow or squeeze text to nothing.
- In a row, text gets the space and controls move below it on phones
  (`ItemRow wideActions`), never the other way round.
- Long user content (titles, emails, URLs) wraps (`break-words` / `break-all`;
  `wrap-anywhere` where it sits in a grid that sizes to it, such as a dialog's
  title, which `break-words` doesn't shrink). One exception: a Settings page's
  header keeps its title to one line, cut short, since it shrinks as the page
  scrolls (a workflow's full name is in its Name field).
- Filters wrap onto more lines; they don't scroll sideways. A pane header's views (`FilterPills`) are one row that scrolls.

## Interaction

- One primary button per screen or dialog, on the right; Cancel to its left.
  A section's create button in its header is that primary ("New entry", "Add
  content", "New post") unless an open item beside it has its own: then it's
  outline. "View on portal" beside it is an outline button in words, not a bare icon (an editor keeps it in words under
  "More actions", as a post's pane header does under 48rem of the shell, Merge into… with it).
- A settings page saves one way: a switch or a select saves as it's changed;
  fields share one primary Save; adding to a list beside its fields (Send
  invite, Add redirect, Add readers) is an outline
  button. An API reference's address (Settings' Source, for a URL) has its own outline Change, beside its field:
  changing it fetches and reads the new address first, a request out that can fail by itself, so it isn't held for
  the page's Save. A GitHub file's repository, file and branch share one outline Change, under them, for the same reason.
- A control's parts read at 3:1 or more on what's under them, in light and dark: a switch's
  off track and its thumb, a progress bar's empty track (outlined, so one at 0 is seen to be empty).
  A setting or menu item the plan doesn't include looks like any other: no lock, no badge, not faded.
  Its accessible description names the plan it needs, and choosing it opens the upgrade prompt.
- Tuti AI's one level is on Tuti AI › General, first (**AI level**, `AiModelSetting`): no feature's page has its own.
  The levels as a segmented control that saves as it's chosen, one short line under the label; Custom, saving
  nothing, shows a row per group (Answers, Inbox, Changelog, Code changes, Translation), each the same control, with
  the model each of its roles runs on behind the ⓘ beside its label (a role a line; no line under the label, so the row
  is one line), and under its own Custom a model for each role. No paragraph explaining it. A model picked from Custom's list saves at once, like a select; an id typed
  there saves on Enter or on leaving its box, with what the server refuses said under it (the one field that doesn't
  wait for the page's Save, since it belongs to the control above the form).
- Anything that can't be undone (delete, merge, remove) asks first in an
  `AlertDialog` that says what will happen. Code changes' Approve is the exception: its review is the
  check, so it goes at once (the post's status change says whom it emails), except when an article's changes hold a
  teammate's unpublished edit, which goes live with it: that asks first.
- Feedback for actions goes in a toast (`sonner`): short and in the past tense
  ("Merged into #12", "Status: Planned").
- While an action runs, its control stays focusable: a button takes `disabled={pending} focusableWhenDisabled`, a select or field
  `readOnly={pending}`; nothing takes the native `disabled` while it may have focus, which drops keyboard focus to the page.
- When what had focus goes away (a dismissed row, a removed item, a closed editor), move focus to the next one, else the
  previous, else the list's heading. Don't reset a field with `key={value}`: the remount drops focus too.
- A setting left empty offers the obvious pick first in its list, marked
  "Suggested" (A post's value's Seats); it isn't picked for the team.
- Users' properties show in words until the team names them: the key in
  sentence case (`company_size` is Company size, `mrr` MRR), a number as a
  number unless its key says it's an id, a time, a year, a zip code or a
  phone number (`propertyLabel`, `formatProperty`, `isAmount`).

## Copy

- **Marketing copy**: short and confident. Headlines and lines sell outcomes; sell only what's shipped, never hedge
  it. The feature pages (and `/old`) have no plan names, limits, thresholds or "with your approval"-style qualifiers:
  which plan has what lives on /pricing, and the details in the help center. The home page is written for a visitor
  who has never heard of Tuti, in that visitor's words, so three things differ there. It says "feature request" and
  "request", which is what that visitor calls a post. It has its own Pricing section, with the plans' names, prices
  and limits, because a price is what such a visitor looks for before starting a trial (the numbers are checked
  against the app's plans when the site is built, `(home)/plans.ts`). And it says how an article update is published
  (as Code changes is set up when a team starts: an update goes live by itself only when Tuti is sure of it and it is
  a small one, and every other one, a larger edit Tuti is sure of too, is drafted for approval; the page calls the
  first kind "the updates it's sure of" and promises no more than that some publish and the rest wait), because "does it publish without asking me?" is that
  visitor's first question; it gives no time or threshold.
  The home page's words are the maintainer's, approved line by line. They say what Tuti does for a team that has set
  it up (a request marked complete and its voters emailed, the changelog sent by email, a help center brought over from
  another tool), not what a new project does before any setting is changed, so a review leaves them as they are: a
  doubt about a line is a question for the maintainer, never a rewording.
- **A brief's facts are for you, not for the screen.** Told how something works, write only what changes what the reader does
  next. A setting's or option's description: one line, under 60 characters, or none. A dialog: a title that asks, then at most
  two short sentences (the consequence they'd regret not knowing, and whether it can be undone). A notice: one sentence and its
  action. No lists of what else happens; that's the help center's. Before you commit, read every string you added and
  cut it to half.
- Plain, short, friendly. Sentence case everywhere ("Possible duplicates",
  not "Possible Duplicates").
- Say "project", "board", "post", "team" (the customer's staff) and "users"
  (people on a portal). Avoid "workspace", "members" and "tickets".
- What users ask for is "a post" one at a time and "Feedback" all together
  (the area, a heading, a count across boards); never "requests" or "feature
  requests" in the team's words (the home page speaks in a visitor's words: Marketing copy, above). A board's own name is the team's to pick
  (the default is "Feature requests"), and the portal may invite its users to
  "Share an idea".
- Name the thing: "Merge into #12", not "Confirm".
