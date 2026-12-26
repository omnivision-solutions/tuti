import { CompassIcon } from "lucide-react";
import Link from "@/components/link";

import { PortalNotFoundMark } from "@/components/portal-menu";
import { MESSAGE_TEXT, MESSAGE_TITLE, PortalMessage } from "@/components/portal-message";
import { buttonVariants } from "@/components/ui/button";
import { portalFrame } from "@/lib/portal-frame";
import { portalPathOn } from "@/lib/portal-products";
import { portalLinks } from "@/lib/portal-request";
import { cn } from "@/lib/utils";

/** The parts a page not found offers besides the home page. */
const ELSEWHERE = [
  { path: "/roadmap", name: "Roadmap" },
  { path: "/changelog", name: "Changelog" },
  { path: "/help", name: "Help center" },
];

/** A page of the portal that isn't there (a board, post, entry or article gone, or a mistyped address): in the portal's own header and footer, with the way home. */
export default async function PortalNotFound() {
  const [at, { productsOff }] = await Promise.all([portalLinks(), portalFrame()]);
  // Not an off product's (docs/plan.md ST37): its pages are missing too.
  const elsewhere = ELSEWHERE.filter(({ path }) => portalPathOn(path, productsOff));
  return (
    // data-portal-not-found: from the first paint (before the page's script runs) the header underlines no part and no
    // part's row shows; once it runs, PortalNotFoundMark takes the marks themselves off (aria-current too).
    <PortalMessage data-portal-not-found icon={CompassIcon}>
      {/* The header and its menu mark no part as this page's, and no part's row shows. */}
      <PortalNotFoundMark />
      <p className="-mb-2 font-heading text-sm font-semibold text-primary">404</p>
      <h1 className={cn(MESSAGE_TITLE, "text-[1.75rem]")}>Page not found</h1>
      <p className={MESSAGE_TEXT}>It may have moved, or the link may be mistyped.</p>
      <Link href={at("/")} className={buttonVariants({ className: "mt-2" })}>
        Go to the home page
      </Link>
      {elsewhere.length > 0 && (
        <nav aria-label="Elsewhere" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {elsewhere.map(({ path, name }) => (
            <Link key={path} href={at(path)} className="text-muted-foreground hover:text-foreground hover:underline">
              {name}
            </Link>
          ))}
        </nav>
      )}
    </PortalMessage>
  );
}
