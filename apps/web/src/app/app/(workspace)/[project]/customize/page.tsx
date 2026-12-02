import { permanentRedirect } from "next/navigation";

/** Customize is Settings' pages with a preview now: its first. */
export default async function CustomizePage(props: PageProps<"/app/[project]/customize">) {
  permanentRedirect(`/app/${(await props.params).project}/settings/branding`);
}
