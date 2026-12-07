import { TRPCError } from "@trpc/server";
import { notFound, redirect } from "next/navigation";

import { cookieCaller } from "@/server/trpc/server";

/**
 * An export's link, from its email (docs/plan.md ST30): signed in as an owner or admin of the project now, it downloads
 * (exports.download, through the router, which decides whether they may). Signed out, they sign in first. Expired or not
 * ready: Import & export, to export again. Anyone else: not found, as the project's settings answer them.
 */
export async function GET(request: Request, context: RouteContext<"/app/[project]/exports/[id]">) {
  const { project, id } = await context.params;
  let url: string;
  try {
    ({ url } = await (await cookieCaller()).exports.download({ project, id }));
  } catch (error) {
    const code = error instanceof TRPCError ? error.code : null;
    if (code === "UNAUTHORIZED") {
      redirect(`/app/auth/sign-in?next=${encodeURIComponent(new URL(request.url).pathname)}`);
    }
    if (code === "CONFLICT") {
      redirect(`/app/${project}/settings/import-export`);
    }
    if (code && code !== "INTERNAL_SERVER_ERROR") {
      notFound();
    }
    throw error;
  }
  redirect(url);
}
