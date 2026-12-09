/** Colour maths shared by the server and the app's previews (no server imports here). */
import { readableOn, readsOn, SURFACES, textColorOn } from "@tuti/shared/colors";

/** A colour typed as hex (`#rrggbb`, or `#rgb` expanded; the `#` optional) as `#rrggbb` in lower case; null if it isn't one. */
export function parseHex(typed: string): string | null {
  const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(typed.trim())?.[1]?.toLowerCase();
  return hex ? `#${hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex}` : null;
}

export { luminance, textColorOn } from "@tuti/shared/colors";


/** Whether `color` stands out from the page in light mode and in dark (a button on any site: the widget's launcher). */
export const readsEverywhere = (color: string) => readsOn(color, SURFACES.light) && readsOn(color, SURFACES.dark);

/**
 * The quiet tint of `color` and the text on it (`--soft`, `--soft-foreground`: a voted idea, the open board, the team's
 * replies), at the lightness of Tuti's own green tints in each mode (globals.css), so they read the same whatever the hue.
 */
const softCss = (color: string, dark: boolean) =>
  dark
    ? `--soft:oklch(from ${color} 0.3 min(c, 0.05) h);--soft-foreground:oklch(from ${color} 0.86 min(c, 0.11) h)`
    : `--soft:oklch(from ${color} 0.955 min(c, 0.035) h);--soft-foreground:oklch(from ${color} 0.43 min(c, 0.13) h)`;

/**
 * CSS that makes `color` the accent (`--primary`, with black or white text on it, and the
 * focus ring) and its tint (`--soft`). In a mode where it would be too faint against the page (a pale yellow in light
 * mode, a navy in dark mode), the accent there is the nearest shade of it that reads (readableOn, as in emails): a grey's, the text colour. Null without a colour.
 */
export function brandCss(color: string | null): string | null {
  if (!color) {
    return null;
  }
  const accent = (surface: number) => {
    const shade = readableOn(color, surface);
    return shade
      ? `--primary:${shade};--primary-foreground:${textColorOn(shade)};--ring:${shade}`
      : "--primary:var(--foreground);--primary-foreground:var(--background);--ring:var(--foreground)";
  };
  // html:not(.dark) and html.dark outrank globals.css's :root and .dark wherever this lands.
  // The tints need relative colours with maths on a channel (Safari 16.4–17 has relative colours without it): a browser
  // without them keeps the default tint rather than none.
  return `html:not(.dark){${accent(SURFACES.light)}}html.dark{${accent(SURFACES.dark)}}@supports (color:oklch(from red 0.5 min(c, 0.1) h)){html:not(.dark){${softCss(color, false)}}html.dark{${softCss(color, true)}}}`;
}
