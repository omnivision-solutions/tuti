import { MergeVisual, shareImage } from "../../../og/og";

export { size } from "../../../og/og";
export const contentType = "image/png";
// Drawn when the site is built (a static export).
export const dynamic = "force-static";
export const alt = "Ship code. Your help center keeps up. A merged pull request updates an article, completes a feature request and drafts a changelog entry.";

export default function Image() {
  return shareImage({ headline: "Ship code.", accent: "Your help center keeps up.", line: "Open-source help center, inbox and feedback board, with Tuti AI.", visual: <MergeVisual /> });
}
