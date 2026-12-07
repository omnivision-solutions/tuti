import { permanentRedirect } from "next/navigation";

type Props = { params: Promise<{ project: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * A Settings page's old address (renamed in the menu): sends it on to `page`, under /settings, for good, with its query
 * kept (a link already sent, a DNS provider's return to the page). The browser keeps the #fragment.
 */
export async function settingsMoved(props: Props, page: string): Promise<never> {
  return pageMoved(props, `settings/${page}`);
}

/** A project's page's old address (renamed): sends it on to `page`, under the project, for good, with its query kept. */
export async function pageMoved(props: Props, page: string): Promise<never> {
  const [{ project }, query] = await Promise.all([props.params, props.searchParams]);
  const search = new URLSearchParams(Object.entries(query).flatMap(([key, value]) => [value ?? []].flat().map((one) => [key, one]))).toString();
  permanentRedirect(`/app/${project}/${page}${search && `?${search}`}`);
}
