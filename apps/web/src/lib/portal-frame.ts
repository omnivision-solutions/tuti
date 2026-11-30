import { cache } from "react";

import { serverCaller } from "@/server/trpc/server";

/** The portal's frame for this request (portal.frame), once per request: the layout and its metadata. */
export const portalFrame = cache(async () => (await serverCaller()).portal.frame({}));
