import { NextResponse } from "next/server";

import { appUrl } from "@/lib/hosts";
import { slackConfig } from "@/lib/slack";
import { cookieCaller, unlessRefused } from "@/server/trpc/server";

/**
 * "Add to Slack" on Settings → Integrations: on to Slack's authorize page, with a state naming the project and who
 * started (slack.connect: owners and admins). Only from the app's own pages (its Sec-Fetch-Site), as Connect GitHub:
 * another site or a link in a chat mustn't start it for a signed-in admin.
 */
export async function GET(request: Request) {
  if (!slackConfig()) {
    return new NextResponse(null, { status: 404 });
  }
  const slug = new URL(request.url).searchParams.get("project") ?? "";
  const connect = request.headers.get("sec-fetch-site") === "same-origin" && (await unlessRefused((await cookieCaller()).slack.connect({ project: slug })));
  if (!connect) {
    return NextResponse.redirect(new URL("/app", appUrl()));
  }
  return NextResponse.redirect(connect.url);
}
