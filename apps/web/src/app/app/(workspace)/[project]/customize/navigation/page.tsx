import { permanentRedirect } from "next/navigation";

/** Moved to Settings → Portal and widget. */
export default async function Moved(props: PageProps<"/app/[project]/customize/navigation">) {
  permanentRedirect(`/app/${(await props.params).project}/settings/navigation`);
}
