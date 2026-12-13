import { emailEventsReader } from "@tuti/jobs";

import { answerEmailEvents } from "@/server/email-events";

/**
 * The email providers' events for projects' emails (docs/plan.md EP2) at their first address: each listed provider's, not
 * only the sender's (Amazon SES's through SNS, PostShiba's), told apart by the request and each checked by its provider.
 * Kept for the subscriptions made to it; each provider has its own address too (./[provider]). Off (404) where no
 * provider listed has events (plain SMTP).
 */
export async function POST(request: Request) {
  return answerEmailEvents(emailEventsReader(request.headers), request);
}
