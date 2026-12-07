import { permanentRedirect, redirect } from "next/navigation";

type Props = { params: Promise<{ project: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * A Settings page's old address (renamed in the menu): sends it on to `page`, under /settings, for good, with its query
 * kept (a link already sent, a DNS provider's return to the page). The browser keeps the #fragment, or takes `card`'s
 * (a page merged into another as one of its cards). `forNow` when where it goes depends on a setting that can change, so
 * the browser doesn't keep it.
 */
export async function settingsMoved(props: Props, page: string, card?: string, forNow = false): Promise<never> {
  const [{ project }, query] = await Promise.all([props.params, props.searchParams]);
  const search = new URLSearchParams(Object.entries(query).flatMap(([key, value]) => [value ?? []].flat().map((one) => [key, one]))).toString();
  const to = `/app/${project}/settings/${page}${search && `?${search}`}${card ? `#${card}` : ""}`;
  if (forNow) redirect(to);
  permanentRedirect(to);
}
