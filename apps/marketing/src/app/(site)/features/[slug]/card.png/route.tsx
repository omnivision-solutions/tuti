import { MergeVisual, type Row, shareImage, WindowVisual } from "../../../../../og/og";
import { FEATURES, feature } from "../../../../features";
import { CONTENT } from "../content";

// Drawn when the site is built (a static export), one per feature page.
export const dynamic = "force-static";
export const generateStaticParams = () => FEATURES.map(({ slug }) => ({ slug }));

// A feature page's share image (its og:image and twitter:image; their alt text is the page's). A route rather than an
// opengraph-image.tsx: Next 16.4's static export can't list an opengraph-image's ids under a dynamic segment (it asks
// generateImageMetadata without the slug).

// Each feature's picture: a window onto it, in the home page's story (Lumen, pull request #230).
const WINDOWS: Record<string, { url: string; query?: string; answer?: string; rows: Row[] }> = {
  "help-center": {
    url: "help.lumen.app",
    query: "Search the help center",
    rows: [
      { text: "Sync with Google Calendar", pill: ["Updated", "done"] },
      { text: "Share a calendar", pill: ["Article", "open"] },
      { text: "Set up reminders", pill: ["Article", "open"] },
    ],
  },
  "tuti-ai": {
    url: "help.lumen.app",
    query: "Does Lumen sync with Google?",
    answer: "Yes. Connect Google in Settings, and changes sync both ways.",
    rows: [{ text: "Sync with Google Calendar", pill: ["Source", "done"] }],
  },
  inbox: {
    url: "tuti.so/app/lumen/inbox",
    rows: [
      { text: "Can I export to CSV?", pill: ["Widget", "plan"] },
      { text: "Invoice for October", pill: ["Email", "open"] },
      { text: "Calendar not syncing", pill: ["AI answered", "done"] },
      { text: "Add a teammate", pill: ["Widget", "plan"] },
    ],
  },
  widget: {
    url: "lumen.app",
    query: "How do I share a calendar?",
    rows: [
      { text: "Help", pill: ["3 articles", "done"] },
      { text: "Messages", pill: ["Reply in 2m", "plan"] },
      { text: "What's new", pill: ["New", "prog"] },
    ],
  },
  feedback: {
    url: "help.lumen.app/feedback",
    rows: [
      { text: "Calendar sync", votes: 42, pill: ["In progress", "prog"] },
      { text: "Dark mode", votes: 31, pill: ["Planned", "plan"] },
      { text: "Export to CSV", votes: 18, pill: ["Open", "open"] },
    ],
  },
  roadmap: {
    url: "help.lumen.app/roadmap",
    rows: [
      { text: "Recurring events", pill: ["Done", "done"] },
      { text: "Google Calendar sync", pill: ["In progress", "prog"] },
      { text: "Dark mode", pill: ["Planned", "plan"] },
      { text: "Shared inboxes", pill: ["Planned", "plan"] },
    ],
  },
  changelog: {
    url: "help.lumen.app/changelog",
    rows: [
      { text: "Two-way Google Calendar sync", pill: ["New", "done"] },
      { text: "Fewer duplicate reminders", pill: ["Improved", "plan"] },
      { text: "Time zones on shared events", pill: ["Fixed", "prog"] },
    ],
  },
};

export async function GET(_request: Request, { params }: RouteContext<"/features/[slug]/card.png">) {
  const { slug } = await params;
  const f = feature(slug)!;
  const window = WINDOWS[slug];
  // The headline in two, as on the page: what comes before its accent phrase, and the phrase.
  const { headline, accent, sub } = CONTENT[slug];
  return shareImage({
    eyebrow: f.name,
    headline: headline.slice(0, -accent.length).trimEnd(),
    accent,
    line: sub,
    visual: window ? <WindowVisual {...window} /> : <MergeVisual />,
  });
}
