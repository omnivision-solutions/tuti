import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PersonPanel } from "@/components/inbox/person-panel";
import { Pane, PaneBody, PaneHeader, PaneLayout } from "@/components/pane";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { initial } from "@/lib/format";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "User · Users" };

/** One of the project's users, by their id in its app: who they are and their properties, beside all their posts, votes and conversations. */
export default async function UserPage(props: PageProps<"/app/[project]/users/[user]">) {
  const { project: slug, user: param } = await props.params;
  // Still encoded (a link cut off mid-escape never gets here: proxy.ts).
  const externalId = decodeURIComponent(param);
  const { user: identity } = await (await serverCaller()).users.person({ project: slug, id: externalId });
  if (!identity) {
    notFound();
  }

  return (
    <PaneLayout>
      <Pane aria-label={identity.name}>
        <PaneHeader back={{ href: `/app/${slug}/users`, label: "All users" }} title={identity.name} />
        <PaneBody className="p-4 @min-[48rem]/app:px-6 @min-[48rem]/app:py-7">
          <div className="flex flex-col gap-6">
            {/* Who they are, first: their face, their name, their address and their app's id for them. */}
            <div data-slot="person-header" className="flex min-w-0 items-center gap-3">
              <Avatar aria-hidden className="size-11 text-base">
                {identity.image && <AvatarImage src={identity.image} alt="" />}
                <AvatarFallback>{initial(identity.name)}</AvatarFallback>
              </Avatar>
              <div className="flex min-w-0 flex-col">
                <p className="font-heading text-xl font-semibold break-words">{identity.name}</p>
                <p className="text-sm break-all text-muted-foreground">
                  {identity.email && `${identity.email} · `}id {externalId}
                </p>
              </div>
            </div>
            {/* Their profile beside what they did (their app's address, as it asserted it; what they did with every
                account that is them, as Users counts it). */}
            <PersonPanel
              slug={slug}
              details={identity.panel}
              page
            />
          </div>
        </PaneBody>
      </Pane>
    </PaneLayout>
  );
}
