import { shareImage } from "../../../og/og";

export { size } from "../../../og/og";
export const contentType = "image/png";
// Drawn when the site is built (a static export).
export const dynamic = "force-static";
export const alt = "Tuti's Privacy Policy.";

export default function Image() {
  return shareImage({ eyebrow: "Legal", headline: "Privacy Policy", line: "What Tuti collects, why, and your choices." });
}
