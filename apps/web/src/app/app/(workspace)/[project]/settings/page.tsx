import { redirect } from "next/navigation";

import { isAdminRole } from "@/lib/roles";
import { settingsGroups } from "@/lib/settings-pages";
import { serverCaller } from "@/server/trpc/server";

/** Settings opens on its first page someone may see: General for owners and admins, Team & roles for the rest. */
export default async function SettingsPage(props: PageProps<"/app/[project]/settings">) {
  const { project: slug } = await props.params;
  // On the team only (settings.role): anyone else gets a 404.
  const { role } = await (await serverCaller()).settings.role({ project: slug });
  redirect(settingsGroups(slug, isAdminRole(role))[0]!.pages[0]!.href);
}
