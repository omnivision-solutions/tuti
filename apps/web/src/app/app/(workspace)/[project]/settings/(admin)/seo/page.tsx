import { settingsMoved } from "@/lib/settings-moved";

/** Settings → SEO is Branding's Search & sharing now. */
export default function Moved(props: PageProps<"/app/[project]/settings/seo">) {
  return settingsMoved(props, "branding", "search-sharing");
}
