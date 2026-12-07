import { redirect } from "next/navigation";

import { serverCaller } from "@/server/trpc/server";

/**
 * A pull request's page before Autopilot reviewed by post and article (links in emails sent then): its activity page
 * now. An email's Edit then (`?select=<update id>`, one of its updates) opens that update's review.
 */
export default async function CodeChangePage(props: PageProps<"/app/[project]/code-changes/[id]">) {
  const [{ project, id }, searchParams] = await Promise.all([props.params, props.searchParams]);
  const select = typeof searchParams.select === "string" ? searchParams.select : null;
  if (select && select !== "likely" && !select.includes(",")) {
    const { path } = await (await serverCaller()).autopilot.reviewPath({ project, change: id, update: select });
    if (path) {
      redirect(`/app/${project}/code-changes/${path}`);
    }
  }
  const query = new URLSearchParams(Object.entries(searchParams).flatMap(([name, value]) => (typeof value === "string" ? [[name, value]] : [])));
  redirect(`/app/${project}/code-changes/activity/${encodeURIComponent(id)}${query.size > 0 ? `?${query}` : ""}`);
}
