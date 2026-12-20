import { Body, Button, Column, Container, Head, Heading, Html, Img, Link, Preview, Row, Section, Text } from "@react-email/components";
import type { DiffLine } from "@tuti/content";
import { readableOn, SURFACES, textColorOn } from "@tuti/shared/colors";
import { Fragment, type ReactNode } from "react";

import { emailLanguage, emailTranslator } from "./language";

/**
 * The colours of emails sent on a project's behalf: the portal's light theme, with Tuti's green where the project has
 * no accent (accentColors).
 */
export const colors = {
  green: "#12804a",
  onGreen: "#ffffff",
  text: "#1c1917",
  /** A paragraph's. */
  body: "#44403c",
  /** Quieter than a paragraph, louder than `muted`: an aside, a footer's link. */
  quiet: "#57534e",
  muted: "#78716c",
  /** A soft fill under a tile, a message, an aside or a diff's unchanged line. */
  softFill: "#fafaf9",
  /** A second button's fill, and the line between rows. */
  faint: "#f5f5f4",
  /** The edge of "Powered by tuti". */
  edge: "#e7e5e4",
  mutedBackground: "#f3f0ea",
  border: "#ece7dd",
  page: "#fffdf8",
  card: "#ffffff",
  soft: "#e8f5ec",
  onSoft: "#0f5e37",
  highlight: "#ffe8d6",
  onHighlight: "#9a3b06",
  destructive: "#e7000b",
  /** --destructive at 10% on white, as the app marks removed lines. */
  destructiveSoft: "#fde6e7",
};

/**
 * The colours of Tuti's own emails (to a team): the home page's, as hex. Ink on paper, the main button lime edged in
 * ink, the card outlined in ink over a hard shadow; lime is never text. What says a state (a diff's lines, a warning)
 * keeps its colour.
 */
export const tutiColors: typeof colors & { ink: string; lime: string } = {
  ...colors,
  ink: "#1c2119",
  lime: "#d7ff49",
  text: "#1c2119",
  body: "#3b3f37",
  quiet: "#4a5045",
  muted: "#5b6156",
  softFill: "#f1f4eb",
  faint: "#ecf0e4",
  edge: "#dadfd2",
  border: "#dadfd2",
  page: "#f6f8f2",
};

/**
 * A project's accent (`Project.brandColor`, `#rrggbb`; null for Tuti's green) in the emails sent on its behalf: the
 * colour, or where it's too faint (under 3:1) the shade of it the portal's light mode uses (readableOn; the text colour
 * for a grey), with black or white text on it; and for text in it (`link`: links at body size) the colour where it reads
 * as text (4.5:1), else that shade. Judged against the portal's light page, as brandCss does, so a project's emails and
 * portal match: the white card is lighter still, so what reads there reads on it.
 */
export function accentColors(accent?: string | null): { accent: string; onAccent: string; link: string } {
  if (!accent || !/^#[0-9a-f]{6}$/i.test(accent)) {
    return { accent: colors.green, onAccent: colors.onGreen, link: colors.green };
  }
  const shown = readableOn(accent, SURFACES.light) ?? colors.text;
  return { accent: shown, onAccent: textColorOn(shown), link: readableOn(accent, SURFACES.light, 4.5) ?? colors.text };
}

/** The main button's style, in the project's accent (accentColors). */
export function buttonStyle(accent?: string | null) {
  const { accent: backgroundColor, onAccent: color } = accentColors(accent);
  return { backgroundColor, color, borderRadius: 10, padding: "12px 20px", fontSize: 15, fontWeight: 600 };
}

/** The main button on Tuti's own emails, as the home page's: lime, edged in ink. */
export const tutiButtonStyle = {
  backgroundColor: tutiColors.lime,
  color: tutiColors.ink,
  border: `1.5px solid ${tutiColors.ink}`,
  borderRadius: 14,
  padding: "12px 22px",
  fontSize: 15,
  fontWeight: 600,
};

/** A second button beside it: quiet, in the text colour, its edge its own fill so the two are one height. */
const secondaryButtonStyle = { ...tutiButtonStyle, backgroundColor: tutiColors.faint, border: `1.5px solid ${tutiColors.faint}` };

/** A link in the card of Tuti's own emails: ink as the text around it, so underlined. */
export const tutiLinkStyle = { color: tutiColors.ink, fontWeight: 600, textDecoration: "underline" };

/**
 * How an email sent on a project's behalf shows it: its name, its accent (Project.brandColor; null for Tuti's green) and
 * whether "Powered by tuti" ends it (false only where the portal hides it too: emailBrand in @tuti/jobs), and its
 * portal's logo (an uploaded WebP) and the text beside it (Project.logoText).
 */
export type EmailBrand = {
  projectName: string;
  accent?: string | null;
  poweredBy?: boolean;
  logo?: { url: string; width: number; height: number } | null;
  logoText?: string;
};

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot" }[c]};`);

/** The logo at the portal header's size: 32px tall, at most 160px wide. */
function logoSize({ width, height }: { width: number; height: number }) {
  const w = Math.min(160, Math.round((width * 32) / height));
  return { w, h: Math.round((w * height) / width) };
}

/**
 * Tuti's own images, from the app's public files (an email can't show an SVG): none without APP_URL, or with one that
 * isn't a URL (the words instead: an email never fails over its picture).
 */
const appImage = (file: string) => {
  const base = process.env.APP_URL;
  return base && URL.canParse(base) ? new URL(`/api/${file}`, base).href : null;
};

/**
 * Tuti's lockup on its own emails (the lime parrot outlined in ink, the wordmark in ink) and in their "Powered by tuti",
 * at their shown sizes; the files are three times that. Each has a thin halo in the colour it sits on, unseen there, so
 * the ink still reads where a dark mode darkens the page under it. New names with each redraw: a sent email keeps the
 * picture it was sent with, and no client shows a cached one at the wrong size.
 */
const TUTI_LOGO = { file: "email-tuti-2.png", width: 69, height: 32 };
const TUTI_BADGE = { file: "email-powered-by-tuti-2.png", width: 42, height: 20 };

/** Where "Powered by tuti" goes, on every installation, self-hosted too: no project or installation in it. */
const POWERED_BY_URL = "https://tuti.so/?utm_source=email&utm_medium=powered_by&utm_campaign=badge";

const SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** Long words in user content (a title, a URL, a repository's name) wrap, so a phone's card never scrolls sideways. */
export const wraps = { overflowWrap: "anywhere", wordBreak: "break-word" } as const;

/**
 * The card's blocks in one kind of email's colours: a project's (exported from here by name) or Tuti's own (the same
 * names from ./tuti). Bound to their colours, not read from a React context: emails are built in server components
 * too, where there is none.
 */
export const cardBlocks = (look: typeof colors) => ({
  /** The small line over a title (what the email is about): in the project's accent, in ink on Tuti's own. */
  Eyebrow({ accent, children }: { accent?: string | null; children: ReactNode }) {
    return <Text style={{ fontSize: 13, fontWeight: 600, color: look === tutiColors ? look.text : accentColors(accent).link, margin: "16px 0 8px", ...wraps }}>{children}</Text>;
  },
  /** The email's title in the card. */
  Title({ children }: { children: ReactNode }) {
    return <Heading as="h1" style={{ fontSize: 24, lineHeight: "30px", letterSpacing: -0.5, fontWeight: 700, color: look.text, margin: "16px 0 10px", ...wraps }}>{children}</Heading>;
  },
  /** A paragraph of the body. */
  Paragraph({ children }: { children: ReactNode }) {
    return <Text style={{ fontSize: 15, lineHeight: "24px", color: look.body, margin: "0 0 16px" }}>{children}</Text>;
  },
  /** A tinted box for an aside (`muted`) or a warning (`warn`). */
  Note({ kind = "muted", children }: { kind?: "muted" | "warn"; children: ReactNode }) {
    const [backgroundColor, color] = kind === "warn" ? ["#fff4ea", look.onHighlight] : [look.softFill, look.quiet];
    return <Text style={{ fontSize: 14, lineHeight: "22px", padding: "12px 14px", borderRadius: 10, backgroundColor, color, margin: "16px 0", ...wraps }}>{children}</Text>;
  },
  /** A link in the footer under the card. */
  FooterLink({ href, children }: { href: string; children: ReactNode }) {
    return (
      <Link href={href} style={{ color: look.quiet, textDecoration: "underline" }}>
        {children}
      </Link>
    );
  },
});

/** The blocks of an email sent on a project's behalf. */
export const projectBlocks = cardBlocks(colors);
export const { Eyebrow, Title, Paragraph, Note, FooterLink } = projectBlocks;

/** A paragraph in the card of Tuti's own emails. */
export const textStyle = { fontSize: 15, lineHeight: "24px", color: tutiColors.body, margin: "0 0 16px" };

/** Tuti's own emails' main button, and a second one (a quiet fill) beside it: a table, so they sit side by side in every client. */
export function Buttons({ href, label, second, small = false }: { href: string; label: string; second?: { href: string; label: string }; small?: boolean }) {
  // A long label ("Publish org/repo#848 now") may break anywhere, so two buttons side by side still fit a phone's card.
  const size = { ...(small ? { padding: "8px 14px", fontSize: 14, borderRadius: 10 } : {}), ...wraps };
  return (
    <table role="presentation" cellPadding={0} cellSpacing={0} style={{ margin: small ? "12px 0 0" : "22px 0 4px", borderCollapse: "separate" }}>
      <tbody>
        <tr>
          <td>
            <Button href={href} style={{ ...tutiButtonStyle, ...size }}>
              {label}
            </Button>
          </td>
          {second && (
            <td style={{ paddingLeft: 10 }}>
              {/* Apart in plain text too, so each link stays whole. */}{" "}
              <Button href={second.href} style={{ ...secondaryButtonStyle, ...size }}>
                {second.label}
              </Button>
            </td>
          )}
        </tr>
      </tbody>
    </table>
  );
}

/** In Tuti's own emails: numbers side by side, each on a soft tile over what it counts ("8", "still true"). */
export function Stats({ items }: { items: { n: number | string; label: string }[] }) {
  // Up to three in a row; four or more two a row (2×2), so a phone's card still fits them (no media queries in email).
  const perRow = items.length > 3 ? 2 : items.length;
  const rows = Array.from({ length: Math.ceil(items.length / perRow) }, (_, r) => items.slice(r * perRow, (r + 1) * perRow));
  return (
    <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} style={{ margin: "18px 0", borderCollapse: "separate" }}>
      <tbody>
        {rows.map((row, r) => (
          <Fragment key={r}>
            {/* 10px apart, across and down: spacer cells and rows, as cells take no margin in email. */}
            {r > 0 && (
              <tr>
                <td colSpan={perRow * 2 - 1} height={10} style={{ height: 10, fontSize: 0, lineHeight: "10px" }} />
              </tr>
            )}
            <tr>
              {row.map((item, i) => (
                <Fragment key={i}>
                  {i > 0 && <td width={10} style={{ width: 10 }} />}
                  <td width={`${Math.floor(96 / perRow)}%`} style={{ backgroundColor: tutiColors.softFill, borderRadius: 12, padding: "12px 14px", verticalAlign: "top" }}>
                    <Text style={{ fontSize: 13, lineHeight: "18px", color: tutiColors.muted, margin: 0 }}>
                      <span style={{ display: "block", fontSize: 22, lineHeight: "28px", fontWeight: 700, letterSpacing: -0.4, color: tutiColors.text }}>{item.n}</span> {item.label}
                    </Text>
                  </td>
                </Fragment>
              ))}
            </tr>
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}

/**
 * In Tuti's own emails, an edit as its lines: removed ones struck through on a soft red, added ones on a soft green,
 * unchanged ones on a soft fill, each with its sign (for plain text too, and where the colours don't show).
 */
export function Diff({ lines, more }: { lines: DiffLine[]; more?: number }) {
  const looks = {
    removed: { sign: "−", color: "#7f1d1d", backgroundColor: colors.destructiveSoft, textDecoration: "line-through" },
    added: { sign: "+", color: colors.onSoft, backgroundColor: colors.soft, textDecoration: "none" },
    same: { sign: " ", color: tutiColors.muted, backgroundColor: tutiColors.softFill, textDecoration: "none" },
  };
  return (
    <>
      <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} style={{ margin: "10px 0 0", borderCollapse: "separate", borderRadius: 10, overflow: "hidden" }}>
        <tbody>
          {lines.map((line, i) => {
            const { sign, ...look } = looks[line.kind];
            return (
              <tr key={i}>
                <td style={{ backgroundColor: look.backgroundColor, padding: "6px 12px" }}>
                  {/* A paragraph: a line of its own in plain text. */}
                  {/* A long word (a URL, a path) wraps, so the line never makes a phone scroll sideways. */}
                  <Text style={{ fontSize: 14, lineHeight: "21px", color: look.color, margin: 0, ...wraps }}>
                    <span style={{ fontWeight: 700, opacity: 0.6 }}>{sign} </span>
                    <span style={{ textDecoration: look.textDecoration }}>{line.text}</span>
                  </Text>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!!more && <Text style={{ fontSize: 13, color: tutiColors.muted, margin: "6px 0 0" }}>{more === 1 ? "1 more line" : `${more} more lines`} in Tuti</Text>}
    </>
  );
}

/**
 * The portal's "Powered by tuti" badge, as a pill under the card: the mark and the drawn wordmark are a picture, grey
 * beside a team's colours (`mono`), in Tuti's own on its emails. A table with rounded corners: where corners aren't
 * supported, a plain bordered box. On emails to a project's customers it's required by Tuti's additional licence terms
 * (AGPL section 7(b)), as on the portal: see ADDITIONAL-TERMS.md at the root of the repository.
 */
function PoweredBy({ mono, language }: { mono: boolean; language?: string }) {
  const look = mono ? colors : tutiColors;
  const image = appImage(mono ? "email-powered-by.png" : TUTI_BADGE.file);
  // Worded around the logo in the email's language, as the portal's footer is.
  const t = emailTranslator(language, "footer");
  return (
    <table role="presentation" cellPadding={0} cellSpacing={0} align="center" style={{ margin: "18px auto 0", borderCollapse: "separate" }}>
      <tbody>
        <tr>
          <td style={{ backgroundColor: look.card, border: `1px solid ${look.edge}`, borderRadius: 999, padding: "6px 12px 6px 10px" }}>
            <Link href={POWERED_BY_URL} style={{ color: look.muted, fontSize: 12, lineHeight: "16px", fontWeight: 500, textDecoration: "none", whiteSpace: "nowrap" }}>
              {t.rich("poweredBy", {
                logo: () =>
                  image ? (
                    <Img key="logo" src={image} width={mono ? 43 : TUTI_BADGE.width} height={mono ? 16 : TUTI_BADGE.height} alt="tuti" style={{ display: "inline-block", verticalAlign: "middle", border: 0 }} />
                  ) : (
                    <strong key="logo" style={{ color: look.text }}>
                      tuti
                    </strong>
                  ),
              })}
            </Link>
          </td>
        </tr>
      </tbody>
    </table>
  );
}

/**
 * The hard shadow under the card of Tuti's own emails, 8px right and 10px down, as on the home page. Drawn as cells
 * filled with ink, not as a box-shadow: Gmail, Yahoo and Outlook for Windows drop those, and no client drops a cell's
 * fill. The card's cell is ink behind it, squared where the shadow shows under the card's corner; a strip beside the
 * card starts 10px down and one under it starts 8px in (an edge in the page's colour), rounded as the shadow's corners
 * where the client rounds. Not in the plain text.
 */
function HardShadow({ children }: { children: ReactNode }) {
  const { ink, page } = tutiColors;
  const strip = { backgroundColor: ink, fontSize: 0, lineHeight: 0 };
  return (
    <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} style={{ borderCollapse: "separate" }}>
      <tbody>
        <tr>
          <td style={{ backgroundColor: ink, borderRadius: "16px 16px 0 16px" }}>{children}</td>
          <td aria-hidden="true" data-skip-in-text="true" width={8} style={{ ...strip, width: 8, borderTop: `10px solid ${page}`, borderTopRightRadius: "8px 26px" }}>
            &nbsp;
          </td>
        </tr>
        <tr>
          <td aria-hidden="true" data-skip-in-text="true" colSpan={2} height={10} style={{ ...strip, height: 10, borderLeft: `8px solid ${page}`, borderRadius: "0 0 16px 24px / 0 0 10px 10px" }}>
            &nbsp;
          </td>
        </tr>
      </tbody>
    </table>
  );
}

/**
 * The frame every Tuti email shares: a header, the white card, then under it the reason for the email (`footer`:
 * why they get it, and how to stop) and "Powered by tuti". The card's blocks are the kind of email's own (cardBlocks).
 * - Sent on a project's behalf to its customers and readers (`project`): its accent's square with the name's first
 *   letter, and its name, as its portal's header; its accent for buttons and links; a neutral page. "Powered by tuti"
 *   unless the project hides it (EmailBrand). With an uploaded logo, the logo and its text instead, as the portal's
 *   header; the logo is WebP, which Outlook for Windows can't show, so there it keeps the letter's square.
 * - From Tuti to a team (no `project`): the home page's look (tutiColors). The lime parrot and the ink wordmark, with
 *   the part of Tuti it's from (`label`: "Code changes") beside them, on the paper page; the card outlined in ink over
 *   its hard shadow (HardShadow), which takes 8px of the page's right gutter; and always "Powered by tuti" in Tuti's
 *   colours.
 */
export function Layout({
  preview,
  label,
  project,
  footer,
  language,
  children,
}: {
  preview: string;
  label?: string;
  project?: EmailBrand;
  footer?: ReactNode;
  /** A reader's email's language (emailLanguage): its `lang` and "Powered by"; none for English. */
  language?: string;
  children: ReactNode;
}) {
  const team = !project;
  const look = team ? tutiColors : colors;
  const { accent, onAccent } = accentColors(project?.accent);
  const logo = team ? appImage(TUTI_LOGO.file) : null;
  // As the portal's header (PortalLogo): with a logo only its text, if any; without one the text or the project's name.
  const name = project && (project.logo ? project.logoText : project.logoText || project.projectName);
  const initial = [...(project?.logoText || project?.projectName || "").trim()][0]?.toUpperCase() ?? "";
  const card = (
    <Section
      style={{
        backgroundColor: colors.card,
        // A project's: the shadow for where it's drawn; the edge for where it isn't (Gmail, Outlook), so the card never fades into the page.
        border: team ? `1.5px solid ${tutiColors.ink}` : `1px solid ${colors.border}`,
        borderRadius: 16,
        padding: "8px 28px 28px",
        boxShadow: team ? undefined : "0 1px 2px rgba(28,25,23,.06), 0 8px 28px rgba(28,25,23,.06)",
        // Inherited by everything in the card, so any long word (a title, a URL, a repository's name) wraps.
        ...wraps,
      }}
    >
      {children}
    </Section>
  );
  return (
    <Html lang={emailLanguage(language)}>
      <Head />
      <Preview>{preview}</Preview>
      {/* No web font (most clients drop them): the home page's Roboto where it's installed, as on Android. */}
      <Body style={{ backgroundColor: team ? look.page : "#f5f5f4", fontFamily: team ? `Roboto, ${SANS}` : `Inter, ${SANS}`, margin: 0 }}>
        <Container style={{ maxWidth: 560, margin: "0 auto", padding: team ? "28px 4px 32px 12px" : "28px 12px 32px" }}>
          {/* A project's logo and name centred over the card, as its footer and "Powered by tuti" are: the row only as wide as them. */}
          <Row style={{ margin: "0 auto 16px" }} width={project ? undefined : "100%"}>
            {project ? (
              <>
                {project.logo ? (
                  <Column
                    style={{ paddingRight: name ? 10 : 0, verticalAlign: "middle" }}
                    // Outlook for Windows can't show WebP: it gets the letter's square, and the name where no text names it (conditional
                    // comments, which React can't write).
                    dangerouslySetInnerHTML={{
                      __html:
                        `<!--[if !mso]><!--><img src="${escapeHtml(project.logo.url)}" width="${logoSize(project.logo).w}" height="${logoSize(project.logo).h}" alt="${project.logoText ? "" : escapeHtml(project.projectName)}" style="display:block;border:0;outline:none"><!--<![endif]-->` +
                        `<!--[if mso]><table role="presentation" cellpadding="0" cellspacing="0"><tr><td aria-hidden="true" width="32" height="32" align="center" style="background-color:${accent};color:${onAccent};font-size:16px;font-weight:700;line-height:32px">${escapeHtml(initial)}</td>${project.logoText ? "" : `<td style="padding-left:10px;font-size:16px;font-weight:650;color:${colors.text};line-height:32px">${escapeHtml(project.projectName)}</td>`}</tr></table><![endif]-->`,
                    }}
                  />
                ) : (
                  <Column style={{ width: 42, verticalAlign: "middle" }}>
                    <table role="presentation" cellPadding={0} cellSpacing={0} style={{ borderCollapse: "separate" }}>
                      <tbody>
                        <tr>
                          <td
                            // The name beside it says it: no "A Acme" for screen readers or in the plain text.
                            aria-hidden="true"
                            data-skip-in-text="true"
                            width={32}
                            height={32}
                            align="center"
                            style={{ width: 32, height: 32, borderRadius: 9, backgroundColor: accent, color: onAccent, fontSize: 16, fontWeight: 700, textAlign: "center", lineHeight: "32px" }}
                          >
                            {initial}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </Column>
                )}
                {name && (
                  <Column style={{ verticalAlign: "middle" }}>
                    <Text style={{ fontSize: 16, fontWeight: 650, letterSpacing: -0.2, color: colors.text, lineHeight: "32px", margin: 0 }}>{name}</Text>
                  </Column>
                )}
              </>
            ) : (
              <>
                <Column style={{ width: logo ? TUTI_LOGO.width + 10 : undefined, verticalAlign: "middle" }}>
                  {logo ? (
                    <Img src={logo} width={TUTI_LOGO.width} height={TUTI_LOGO.height} alt="tuti" style={{ border: 0 }} />
                  ) : (
                    <Text style={{ fontSize: 22, fontWeight: 800, letterSpacing: -0.5, color: look.text, lineHeight: "28px", margin: 0 }}>tuti</Text>
                  )}
                </Column>
                {label && (
                  <Column style={{ verticalAlign: "middle" }}>
                    <Text style={{ fontSize: 15, fontWeight: 500, color: look.muted, lineHeight: "28px", margin: "0 0 0 2px" }}>{label}</Text>
                  </Column>
                )}
              </>
            )}
          </Row>
          {team ? <HardShadow>{card}</HardShadow> : card}
          {/* Centred under the card, not under the card and its shadow's 8px. */}
          <div style={{ paddingRight: team ? 8 : 0 }}>
            {footer && (
              <Text style={{ fontSize: 13, lineHeight: "20px", color: look.muted, textAlign: "center", margin: "20px 0 0" }}>
                {footer}
              </Text>
            )}
            {(team || project.poweredBy !== false) && <PoweredBy mono={!team} language={language} />}
          </div>
        </Container>
      </Body>
    </Html>
  );
}
