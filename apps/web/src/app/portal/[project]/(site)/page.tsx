import { notFound, redirect } from "next/navigation";

import { portalLinks } from "@/lib/portal-request";
import { serverCaller } from "@/server/trpc/server";

/** The portal's home: what the team picked (Customize → Navigation → Home page), Feedback unless they did (portal.shell). */
export default async function PortalHome() {
  const { home } = await (await serverCaller()).portal.shell({});
  // None for someone who may not read the portal (proxy.ts sends them to sign in first).
  if (!home) {
    notFound();
  }
  redirect((await portalLinks())(home));
}
