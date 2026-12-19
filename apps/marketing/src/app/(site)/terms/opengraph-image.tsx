import { shareImage } from "../../../og/og";

export { size } from "../../../og/og";
export const contentType = "image/png";
// Drawn when the site is built (a static export).
export const dynamic = "force-static";
export const alt = "Tuti's Terms of Service.";

export default function Image() {
  return shareImage({ eyebrow: "Legal", headline: "Terms of Service", line: "The terms for using Tuti's hosted service." });
}
