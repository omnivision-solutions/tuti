import { permanentRedirect } from "next/navigation";

/** Moved to Settings → Help center, its Old addresses card. */
export default async function Moved(props: PageProps<"/app/[project]/customize/redirects">) {
  permanentRedirect(`/app/${(await props.params).project}/settings/help-center#redirects`);
}
