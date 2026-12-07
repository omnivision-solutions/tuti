import { permanentRedirect } from "next/navigation";

/** Moved to Settings → Help center, its card. */
export default async function Moved(props: PageProps<"/app/[project]/customize/content-actions">) {
  permanentRedirect(`/app/${(await props.params).project}/settings/help-center#article-page`);
}
