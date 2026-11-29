import { NextResponse } from "next/server";

import { resumeEmailSending } from "@/server/email-pause";

/**
 * Resumes the pause the operator's link names (its signed token: whoever has the link may), from the resume page's
 * button. A POST, so link scanners can't resume anything; back to the page, which says what happened.
 */
export async function POST(request: Request) {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  const result = await resumeEmailSending(token);
  if (result.error === "This link doesn't work any more") {
    return new NextResponse(result.error, { status: 404 });
  }
  // Back on the page, which says where the project's email stands (resumed, or paused again since). Relative: it stays
  // on the host it was asked at.
  return new NextResponse(null, { status: 303, headers: { location: `/app/admin/email/resume?token=${encodeURIComponent(token)}` } });
}
