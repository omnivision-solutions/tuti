import { NextResponse } from "next/server";

import { appUrl } from "@/lib/hosts";
import { slackConfig, verifySlackState } from "@/lib/slack";
import { cookieCaller, unlessRefused } from "@/server/trpc/server";

/**
 * The Slack app's Redirect URL: Slack's authorize page comes back with `code` and our `state` (or `error` when the person
 * cancelled). slack.finish checks the state is this project's and this person's, and keeps the install; the project's
 * Integrations page says how it went.
 */
export async function GET(request: Request) {
  if (!slackConfig()) {
    return new NextResponse(null, { status: 404 });
  }
  const params = new URL(request.url).searchParams;
  const state = params.get("state") ?? "";
  const slug = verifySlackState(state)?.[0];
  if (!slug) {
    return NextResponse.redirect(new URL("/app", appUrl()));
  }
  const back = (result?: string) => NextResponse.redirect(new URL(`/app/${slug}/settings/integrations${result ? `?slack=${result}` : ""}`, appUrl()));
  // Cancelled on Slack's page: back as it was.
  if (params.has("error")) {
    return back();
  }
  const finished = await unlessRefused((await cookieCaller()).slack.finish({ project: slug, state, code: params.get("code") ?? undefined }));
  return back(finished ? finished.result : "expired");
}
