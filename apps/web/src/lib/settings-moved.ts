import { permanentRedirect } from "next/navigation";

type Props = { params: Promise<{ project: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * A Settings page's old address (renamed in the menu, or merged into another): sends it on to `page`, under /settings,
 * for good, with its query kept (a link already sent, a DNS provider's return to the page). A page merged into another
 * names its card there (`page#card`); otherwise the browser keeps the #fragment.
 */
export async function settingsMoved(props: Props, page: string): Promise<never> {
  const [{ project }, query] = await Promise.all([props.params, props.searchParams]);
  const search = new URLSearchParams(Object.entries(query).flatMap(([key, value]) => [value ?? []].flat().map((one) => [key, one]))).toString();
  const [path, card] = page.split("#");
  permanentRedirect(`/app/${project}/settings/${path}${search && `?${search}`}${card ? `#${card}` : ""}`);
}
