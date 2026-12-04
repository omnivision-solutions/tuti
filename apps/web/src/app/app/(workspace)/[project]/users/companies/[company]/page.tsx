import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { EmptyState } from "@/components/empty-state";
import { ConversationStatusText } from "@/components/inbox/conversation-status";
import { Links, Section } from "@/components/inbox/person-panel";
import { PageNav } from "@/components/page-nav";
import { Pane, PaneBody, PaneHeader, PaneLayout } from "@/components/pane";
import { PostStatusBadge } from "@/components/post-status-badge";
import { cn } from "@/lib/utils";
import { COMPANY_PAGE_SIZE } from "@/server/operations/users-page";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Company · Users" };

const PARTS = ["people", "votes", "conversations"] as const;

/**
 * One of the project's companies, by its name as Companies groups them (trimmed and lowercase): every record of that
 * name's facts, then its people, their votes and their conversations.
 */
export default async function CompanyPage(props: PageProps<"/app/[project]/users/companies/[company]">) {
  const { project: slug, company: param } = await props.params;
  const searchParams = await props.searchParams;
  // Each part's page, from 1.
  const pages = Object.fromEntries(PARTS.map((part) => [part, Math.max(1, Number.parseInt(String(searchParams[part] ?? "1"), 10) || 1)])) as Record<(typeof PARTS)[number], number>;
  const from = (part: (typeof PARTS)[number]) => Math.min((pages[part] - 1) * COMPANY_PAGE_SIZE, 1_000_000);
  // Still encoded (a link cut off mid-escape never gets here: proxy.ts).
  const { company } = await (await serverCaller()).companies.page({
    project: slug,
    name: decodeURIComponent(param).slice(0, 200),
    people: from("people"),
    votes: from("votes"),
    conversations: from("conversations"),
  });
  if (!company) {
    notFound();
  }
  const base = `/app/${slug}/users/companies/${param}`;
  const href = (part: (typeof PARTS)[number], to: number) => {
    const params = new URLSearchParams(Object.entries({ ...pages, [part]: to }).flatMap(([key, page]) => (page > 1 ? [[key, String(page)]] : [])));
    return params.size > 0 ? `${base}?${params}` : base;
  };
  /** A part of the page: its rows, or what it has none of, and its pages. */
  const part = (name: (typeof PARTS)[number], title: string, empty: string, total: number, items: { href: string; title: string; meta: ReactNode }[]) => {
    const page = pages[name];
    const more = page * COMPANY_PAGE_SIZE < total;
    return (
      <Section title={title} count={total} card>
        {items.length === 0 ? <EmptyState title={empty} className="py-6" /> : <Links items={items} empty={empty} rows />}
        {(page > 1 || more) && (
          <PageNav label={`${title} pages`} back={page > 1 ? { href: href(name, page - 1), label: "Previous" } : null} on={more ? { href: href(name, page + 1), label: "Next" } : null} />
        )}
      </Section>
    );
  };
  // What its records say of it: each one's id in the team's app, domain and properties, one group per record.
  const facts = company.records
    .map((record) => [
      ...(record.externalId !== null ? [{ key: "id", label: "Id", text: record.externalId }] : []),
      ...(record.domain !== null ? [{ key: "domain", label: "Domain", text: record.domain }] : []),
      ...record.properties.map((property) => ({ ...property, key: `property:${property.key}` })),
    ])
    .filter((entries) => entries.length > 0);

  return (
    <PaneLayout>
      <Pane aria-label={company.name}>
        <PaneHeader back={{ href: `/app/${slug}/users?view=companies`, label: "All companies" }} title={company.name} />
        <PaneBody className="p-4 @min-[48rem]/app:px-6 @min-[48rem]/app:py-7">
          {/* On phones the header has only the way back (its heading is for screen readers): the name here instead. */}
          <p aria-hidden className="mb-5 font-heading text-xl font-semibold break-words @min-[48rem]/app:hidden">
            {company.name}
          </p>
          <div className={cn("grid gap-6 lg:items-start", facts.length > 0 && "lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]")}>
            {facts.length > 0 && (
              // On a muted fill, not a card: the page is a pane (no card in a card), as a user's page has it.
              <div aria-label="Facts" role="group" className="flex flex-col divide-y rounded-xl bg-muted/60 px-4">
                {facts.map((entries, i) => (
                  <dl key={i} className="grid grid-cols-[fit-content(50%)_minmax(0,1fr)] gap-x-3 gap-y-0.5 py-4 text-sm">
                    {entries.map((fact) => (
                      <div key={fact.key} className="contents">
                        <dt className="break-all text-muted-foreground">{fact.label}</dt>
                        <dd className="min-w-0 break-words">{fact.text}</dd>
                      </div>
                    ))}
                  </dl>
                ))}
              </div>
            )}
            <div className="flex min-w-0 flex-col gap-8">
              {part(
                "people",
                "People",
                "No people",
                company.people.total,
                company.people.items.map((person) => ({
                  href: `/app/${slug}/users/${encodeURIComponent(person.id)}`,
                  title: person.name,
                  meta: person.email && <span className="max-w-48 truncate sm:max-w-72">{person.email}</span>,
                })),
              )}
              {part(
                "votes",
                "Votes",
                "No votes",
                company.votes.total,
                company.votes.items.map((post) => ({
                  href: `/app/${slug}/p/${post.number}`,
                  title: post.title,
                  meta: (
                    <>
                      <span className="tabular-nums">{post.votes === 1 ? "1 vote" : `${post.votes} votes`}</span>
                      <PostStatusBadge status={post.status} />
                    </>
                  ),
                })),
              )}
              {part(
                "conversations",
                "Conversations",
                "No conversations",
                company.conversations.total,
                company.conversations.items.map((conversation) => ({
                  href: `/app/${slug}/inbox/${conversation.number}`,
                  title: conversation.subject,
                  meta: (
                    <>
                      <span className="max-w-32 truncate max-sm:hidden">{conversation.who}</span>
                      #{conversation.number}
                      <ConversationStatusText status={conversation.status} />
                    </>
                  ),
                })),
              )}
            </div>
          </div>
        </PaneBody>
      </Pane>
    </PaneLayout>
  );
}
