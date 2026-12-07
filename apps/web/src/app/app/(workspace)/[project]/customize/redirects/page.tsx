import { redirect } from "next/navigation";

import { projectShell } from "@/lib/product-sections";

/** Moved to Settings → Help center, its Old addresses card; while Help center is off they're on Address (so not for good). */
export default async function Moved(props: PageProps<"/app/[project]/customize/redirects">) {
  const { project } = await props.params;
  const off = (await projectShell(project))?.productsOff.includes("HELP_CENTER");
  redirect(`/app/${project}/settings/${off ? "address" : "help-center"}#redirects`);
}
