import { emailEvents } from "@tuti/jobs";

import { answerEmailEvents } from "@/server/email-events";

/**
 * A listed provider's events at an address of its own (docs/plan.md, Email providers, EP12): `ses` (SNS) or `postshiba`,
 * all live at once, so a change of sender still counts the late bounces and complaints of the one before. 404 for one
 * the server doesn't list.
 */
export async function POST(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  return answerEmailEvents(emailEvents((await params).provider), request);
}
