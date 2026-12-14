import { TRPCError } from "@trpc/server";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";

import { SLUG_PATTERN } from "@/lib/project-slugs";
import type { Reaction } from "@/lib/reactions";
import { ssoContext } from "@/server/trpc/context";
import { createCaller, unlessRefused } from "@/server/trpc/server";

/**
 * What's new per person, for the widget script on customers' sites when the page signs
 * its users in (Tuti.identify): GET says up to when this person has seen the project's
 * announcements, on any device; POST `{ at }` records that they've seen them up to `at`
 * (it never moves back). The script only calls it when this browser hasn't seen the
 * latest announcement, or after the panel showed it. GET also says how many of the team's
 * messages to them in the support inbox they haven't seen (`messages`; 0 with the inbox off), and when the
 * latest announcement they may read was (`latest`: with entries for their reader groups, which
 * /api/widget/latest, everyone's, leaves out; null on a private portal they may not read). With the popup on, that
 * announcement's card too (`announcement`, in `?language=` as /api/widget/latest picks it), for the popup: a private
 * portal's, or a newer one for their groups, isn't in /api/widget/latest's. GET also says which reactions they left on it
 * (`cardReactions`), and with `?entry=<slug>` (the popup's public card) on that one (`reactions`); PUT `{ entry, reaction, reacted }`
 * saves one (the state wanted, as changelog.react) and answers the entry's counts now. A PUT, not a POST: a release from
 * before it refuses one, where a POST would be taken for "seen".
 *
 * Signed in with a fresh SSO token from the customer's app as a bearer token (checked like
 * /sso: signature, lifetime, single use), never cookies, so any site may call it; the
 * answer is this person's, so it's never cached.
 */
const headers = { "access-control-allow-origin": "*", "cache-control": "no-store" };

/** The caller a fresh SSO token from the customer's app says (ssoContext), for the project `?project=` names; else null. */
async function signedIn(request: Request) {
  const slug = new URL(request.url).searchParams.get("project") ?? "";
  const token = /^Bearer (\S{1,8192})$/.exec(request.headers.get("authorization") ?? "")?.[1];
  const context = SLUG_PATTERN.test(slug) && token ? await ssoContext(slug, token) : null;
  return context && { caller: createCaller(context), slug };
}

const refused = () => Response.json({ error: "Sign in with a fresh token from your app" }, { status: 401, headers });

export async function GET(request: Request) {
  const signed = await signedIn(request);
  const params = new URL(request.url).searchParams;
  const seen = signed && (await unlessRefused(signed.caller.widget.seen({ project: signed.slug, language: params.get("language") ?? undefined })));
  // Their reactions on the popup's public card (`?entry=`), and on their own card (`cardReactions`) where that's another.
  const reactionsOn = (slug: string | null | undefined) =>
    signed && seen && slug ? unlessRefused(signed.caller.changelog.myReactions({ project: signed.slug, slug })).then((mine) => mine?.reactions) : undefined;
  const entry = params.get("entry");
  const card = seen?.announcement?.slug;
  const [reactions, cardReactions] = await Promise.all([reactionsOn(entry), card === entry ? undefined : reactionsOn(card)]);
  return seen
    ? Response.json({ ...seen, ...(reactions && { reactions }), ...(card && { cardReactions: card === entry ? reactions : cardReactions }) }, { headers })
    : refused();
}

export async function POST(request: Request) {
  const signed = await signedIn(request);
  if (!signed) {
    return refused();
  }
  const body = (await request.json().catch(() => null)) as { at?: unknown } | null;
  return answered(async () => {
    const { seenAt } = await signed.caller.changelog.seen({ project: signed.slug, at: body?.at as string | undefined });
    return { seen: seenAt };
  });
}

export async function PUT(request: Request) {
  const signed = await signedIn(request);
  if (!signed) {
    return refused();
  }
  const body = (await request.json().catch(() => null)) as { entry?: unknown; reaction?: unknown; reacted?: unknown } | null;
  return answered(async () => {
    const { reactions } = await signed.caller.changelog.react({
      project: signed.slug,
      slug: body?.entry as string,
      reaction: body?.reaction as Reaction,
      reacted: body?.reacted as boolean,
    });
    return { reactions };
  });
}

/** An operation's answer; its own refusal with its status and words (a bad `at`, say); anything unexpected stays an error. */
async function answered(run: () => Promise<object>) {
  try {
    return Response.json(await run(), { headers });
  } catch (error) {
    if (error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR") {
      return Response.json({ error: error.message }, { status: getHTTPStatusCodeFromError(error), headers });
    }
    throw error;
  }
}

/** CORS preflight: the bearer token makes every call one. */
export function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, PUT",
      "access-control-allow-headers": "authorization, content-type",
      "access-control-max-age": "86400",
    },
  });
}
