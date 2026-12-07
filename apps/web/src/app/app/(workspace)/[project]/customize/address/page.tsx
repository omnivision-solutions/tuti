import { permanentRedirect } from "next/navigation";

/** Moved to Settings → Address. */
export default async function Moved(props: PageProps<"/app/[project]/customize/address">) {
  permanentRedirect(`/app/${(await props.params).project}/settings/address`);
}
