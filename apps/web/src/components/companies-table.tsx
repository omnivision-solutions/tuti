import { cn } from "cn";
import Link from "@/components/link";

import { EmptyState } from "@/components/empty-state";
import { PageNav } from "@/components/page-nav";
import { buttonVariants } from "@/components/ui/button";
import { askingTotal } from "@/lib/format";
import { propertyHeadings, type PropertyFormats } from "@/lib/property-formats";
import { USERS_SYNC_DOCS } from "@/lib/tuti-help";
import { HelpLink } from "@/components/help-link";
import { COMPANY_SORTS } from "@/server/operations/users";
import { serverCaller } from "@/server/trpc/server";

const PER_PAGE = 50;

type Sort = (typeof COMPANY_SORTS)[number];

/**
 * Users' Companies (companies.list): each company its users are at, how many, their votes and Who's asking's total over
 * them, the most first of the heading picked (users to start with); a company, with its domain, opens its page.
 */
export async function CompaniesTable({
  slug,
  page,
  sort: asked,
  formats,
}: {
  slug: string;
  page: number;
  /** As the address has it: one companies.list doesn't know is by users. */
  sort: unknown;
  formats: PropertyFormats;
}) {
  const sort: Sort = COMPANY_SORTS.find((s) => s === asked) ?? "users";
  const { companies, property, nextCursor } = await (await serverCaller()).companies.list({ project: slug, sort, limit: PER_PAGE, cursor: (page - 1) * PER_PAGE });
  if (companies.length === 0 && page === 1) {
    return (
      <EmptyState
        title="No companies yet"
        description="Your users' company property puts them here, from your app's sign-in token or the API (users.sync)."
        action={
          <HelpLink page={USERS_SYNC_DOCS} className={buttonVariants({ variant: "outline", size: "sm" })}>
            Syncing users
          </HelpLink>
        }
      />
    );
  }
  // On phones, the company and one number (Who's asking's total when there is one, else its users); the rest from tablet width up.
  const wide = (column: Sort) => (column === "votes" || (column === "users" && property) ? "hidden md:table-cell" : undefined);
  const href = ({ to = page, by = sort }: { to?: number; by?: Sort }) =>
    `?${new URLSearchParams({ view: "companies", ...(by !== "users" && { sort: by }), ...(to > 1 && { page: String(to) }) })}`;
  /** A column's heading: a link that sorts by it, the most first (from the first page), marked while it does. */
  const sortHeading = (by: Sort, label: string) => (
    <th scope="col" aria-sort={sort === by ? "descending" : undefined} className={cn("text-right break-all", wide(by))}>
      <Link href={href({ to: 1, by })} className={sort === by ? "text-foreground underline underline-offset-4" : "hover:text-foreground"}>
        {label}
      </Link>
    </th>
  );

  return (
    <>
      {/* On the Users pane, the whole of its width. */}
      <div className="-mx-3 shrink-0 overflow-x-auto px-1 @min-[48rem]/app:-mx-4 @min-[48rem]/app:px-2">
          <table className="w-full text-sm">
            <thead className="text-left text-xs font-medium text-muted-foreground">
              <tr className="[&>th]:px-2 [&>th]:pb-2 [&>th]:font-medium">
                <th scope="col">Company</th>
                {sortHeading("users", "Users")}
                {sortHeading("votes", "Votes")}
                {property && sortHeading("total", propertyHeadings(formats, [property], ["Company", "Users", "Votes"]).get(property)!)}
              </tr>
            </thead>
            <tbody>
              {companies.map((company) => (
                <tr key={company.name} className="border-t [&>td]:px-2 [&>td]:py-2">
                  <td className="min-w-40">
                    {/* On phones, the domain under the name. */}
                    <div className="flex flex-col sm:flex-row sm:items-baseline sm:gap-2">
                      <Link href={`/app/${slug}/users/companies/${encodeURIComponent(company.name)}`} className="font-medium break-words hover:underline">
                        {company.name}
                      </Link>
                      {company.domain && <span className="text-xs break-all text-muted-foreground">{company.domain}</span>}
                    </div>
                  </td>
                  <td className={cn("text-right tabular-nums", wide("users"))}>{company.users}</td>
                  <td className={cn("text-right tabular-nums", wide("votes"))}>{company.votes}</td>
                  {property && <td className="text-right tabular-nums">{company.total === null ? <span className="text-muted-foreground">–</span> : askingTotal(company.total, property, formats)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
      </div>
      {(page > 1 || nextCursor) && (
        <PageNav back={page > 1 ? { href: href({ to: page - 1 }), label: "Previous" } : null} on={nextCursor ? { href: href({ to: page + 1 }), label: "Next" } : null} />
      )}
    </>
  );
}
