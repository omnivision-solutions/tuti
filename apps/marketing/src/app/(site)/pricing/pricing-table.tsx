"use client";

import { Popover, PopoverArrow, PopoverContent, PopoverTitle, PopoverTrigger } from "@tuti/ui/popover";
import { cn } from "cn";
import { ArrowRightIcon, CheckIcon, ChevronDownIcon, CoinsIcon, LayoutListIcon, MailIcon } from "lucide-react";
import { type CSSProperties, type ReactNode, useState } from "react";

import { inApp, type PlanFacts, type Plans } from "../../links";

type Plan = Plans["plans"][number];
type Interval = "month" | "year";

const number = (value: number | null) => (value === null ? "Unlimited" : value.toLocaleString("en"));
/** As a card's lines show a number: 10k, 100k from ten thousand up, smaller ones in full (1,000). */
const compact = (value: number | null) => (value !== null && value >= 10_000 ? `${(value / 1000).toLocaleString("en")}k` : number(value));
const days = (value: number | null) =>
  value === null ? "Unlimited" : value % 365 === 0 ? `${value / 365} ${value === 365 ? "year" : "years"}` : `${value} days`;
/** "a, b and c". */
const list = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : (items[0] ?? ""));

/** What a month costs billed `interval` (the other way where it's sold only that way); null for a plan not sold. */
const perMonth = (plan: Plan, interval: Interval) => (plan.price ? (plan.price[interval] ?? plan.price.month ?? plan.price.year) : null);

/**
 * The page's headline row with the Monthly and Yearly pill at its end, the plans side by side, what every plan has,
 * then (opened) every feature plan by plan, priced monthly or yearly as picked. Its look is pricing.css.
 */
export function PricingTable({ plans, yearlyNote, children }: { plans: Plan[]; yearlyNote: string | null; children: ReactNode }) {
  const [interval, setBilled] = useState<Interval>("month");
  const every = (has: (facts: PlanFacts) => boolean) => plans.every(({ facts }) => has(facts));
  const shared = [
    ...(every((facts) => facts.team === null) ? ["unlimited team members"] : []),
    "help center",
    ...(every((facts) => facts.aiAnswers) ? ["Tuti AI answers"] : []),
    ...(every((facts) => facts.features.codeChanges) ? ["Code changes"] : []),
    "inbox",
    "feedback",
    "roadmap",
    "changelog",
  ];
  return (
    <section style={{ "--plans": plans.length } as CSSProperties}>
      <div className="pp-row">
        <div>{children}</div>
        {/* Monthly or yearly, as native radios (arrow keys move between them). */}
        <div role="radiogroup" aria-label="Billed" className="pp-switch">
          {(["month", "year"] as const).map((each) => (
            <label key={each}>
              <input type="radio" name="billed" value={each} checked={interval === each} onChange={() => setBilled(each)} className="sr-only" />
              {each === "month" ? "Monthly" : "Yearly"}
              {each === "year" && yearlyNote && <span className="pp-save">{yearlyNote}</span>}
            </label>
          ))}
        </div>
      </div>
      <ul className="pp-plans">
        {plans.map((plan, index) => (
          <Card key={plan.name} plan={plan} previous={plans[index - 1]} interval={interval} credits={plans.some(({ facts }) => facts.credits !== null || facts.startCredits !== null)} />
        ))}
      </ul>
      <div className="pp-after">
        <p className="pp-every">
          <b>On every plan:</b> {list(shared)}.
        </p>
        {/* Native: the summary is a button that reads as expanded or collapsed, and opens with Enter or Space. */}
        <details className="pp-details">
          <summary className="pp-toggle">
            Compare all features
            <ChevronDownIcon aria-hidden />
          </summary>
          <Comparison plans={plans} interval={interval} />
        </details>
      </div>
    </section>
  );
}

function Card({ plan, previous, interval, credits }: { plan: Plan; previous?: Plan; interval: Interval; credits: boolean }) {
  const { facts } = plan;
  const more = previous ? yesNo(facts).filter(([text, has]) => has && !yesNo(previous.facts).some(([other, had]) => other === text && had)) : [];
  const tip = (label: string) => <CreditsTip buy={facts.creditsBuy} credits={facts.credits} emails={facts.emails} label={label} />;
  return (
    <li className={cn("pp-card", plan.featured && "is-up")}>
      <div className="pp-top">
        <div className="pp-name-row">
          <h2 className="pp-name">{plan.name}</h2>
          {plan.featured && <span className="site-badge">Most popular</span>}
        </div>
        <p className="pp-price">
          {plan.byQuote ? (
            <b className="is-words">By quote</b>
          ) : (
            <>
              <b>${perMonth(plan, interval) ?? 0}</b>
              <span className="pp-per">{plan.price ? "a month per project" : "forever"}</span>
            </>
          )}
        </p>
        <p className="pp-billed">
          {plan.price?.year != null && (interval === "year" || plan.price.month === null)
            ? `$${(plan.price.year * 12).toLocaleString("en")} billed yearly`
            : plan.price
              ? "Billed monthly"
              : plan.byQuote
                ? "Priced for your team"
                : "No card needed"}
        </p>
      </div>
      {/* The plan's three numbers, each on a line with its icon. */}
      <ul className="pp-list">
        {credits && (
          <li className="pp-line">
            <Tile icon={<CoinsIcon aria-hidden />} />
            {/* A month's credits, the free plan's to start with, a plan by quote, or none. */}
            {plan.byQuote ? (
              <span>{tip("Credits")} by quote</span>
            ) : facts.credits !== null ? (
              <span>
                <b>{number(facts.credits)}</b> {tip("credits a month")}
              </span>
            ) : facts.startCredits !== null ? (
              <span>
                <b>{number(facts.startCredits)}</b> {tip("credits to start")}
              </span>
            ) : (
              <span>
                <NotIncluded /> {tip("credits a month")}
              </span>
            )}
          </li>
        )}
        <li className="pp-line">
          <Tile icon={<LayoutListIcon aria-hidden />} />
          <span>
            <b>{compact(facts.boards)}</b> feedback boards
          </span>
        </li>
        <li className="pp-line">
          <Tile icon={<MailIcon aria-hidden />} />
          <span>
            <b>{compact(facts.emails)}</b> emails a month
          </span>
        </li>
      </ul>
      <div className="pp-plus">
        {previous ? (
          more.length > 0 && (
            <>
              <p className="pp-plus-h">Everything in {previous.name}, plus</p>
              <ul className="pp-ticks">
                {more.map(([text]) => (
                  <li key={text}>
                    <Tick /> {text === "Private help center" ? <PrivateTip /> : text}
                  </li>
                ))}
              </ul>
            </>
          )
        ) : (
          <>
            {/* The whole product only where the plan has its AI too (Code changes comes with Tuti AI's answers). */}
            <p className="pp-plus-h">{facts.features.codeChanges ? "The whole product" : "Includes"}</p>
            <p className="pp-plus-p">
              {list(["Help center", "inbox", "feedback", ...(facts.features.codeChanges ? ["Tuti AI", "Code changes"] : facts.aiAnswers ? ["Tuti AI answers"] : [])])}
            </p>
          </>
        )}
      </div>
      {/* Last, after a growing list: the cards' buttons line up. */}
      <div className="pp-foot">
        <a href={inApp(plan.cta.href)} className="site-cta is-wide">
          {plan.cta.label}
          <span className="site-cta-arrow" aria-hidden>
            <ArrowRightIcon />
          </span>
        </a>
      </div>
    </li>
  );
}

/** A line's icon in a small ink-outlined square. */
const Tile = ({ icon }: { icon: ReactNode }) => <span className="site-tile">{icon}</span>;

/** A tick in an ink circle; named "Included" where it stands alone as a table's value. */
const Tick = ({ label }: { label?: string }) => (
  <span className="site-tick" role={label ? "img" : undefined} aria-label={label}>
    <CheckIcon aria-hidden />
  </span>
);

/** A plan's yes/no lines, as its card lists what it adds: [text, whether the plan has it]. */
const yesNo = (facts: PlanFacts): [string, boolean][] => [
  ["Your own domain", facts.features.customDomain],
  ["Subpath on your domain", facts.features.sitePath],
  ["Private help center", facts.features.privatePortal],
  ["Tuti AI answers", facts.aiAnswers],
  ["Code changes", facts.features.codeChanges],
  ["Fine-tune Code changes", facts.features.aiTuning],
  ["Support and changelog emails from your domain", facts.features.emailDomain],
  ...facts.extras.map((extra): [string, boolean] => [extra, true]),
];

/** A dotted-underlined label that opens a light card above it on hover, tap or focus. */
function Tip({ label, title, children }: { label: string; title: string; children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger openOnHover delay={100} className="pp-tip">
        {label}
      </PopoverTrigger>
      {/* A white card with the ink outline and the hard ink shadow, as the Features menu's. */}
      <PopoverContent side="top" sideOffset={10} className="w-[280px] rounded-[14px] border-[1.5px] border-[color:var(--site-ink)] bg-[var(--site-surface)] px-4 py-3.5 text-left font-[family-name:var(--site-text)] text-[color:var(--site-ink)] shadow-[6px_8px_0_var(--site-ink)] ring-0">
        {/* A square turned 45° with the card's fill and two edges, half hidden under the card. */}
        <PopoverArrow className="size-3 rotate-45 border-[1.5px] border-[color:var(--site-ink)] bg-[var(--site-surface)] data-[side=bottom]:-top-[7px] data-[side=bottom]:border-r-0 data-[side=bottom]:border-b-0 data-[side=top]:-bottom-[7px] data-[side=top]:border-t-0 data-[side=top]:border-l-0" />
        <PopoverTitle className="mb-2.5 font-[family-name:var(--site-text)] text-[15px] font-bold">{title}</PopoverTitle>
        {children}
      </PopoverContent>
    </Popover>
  );
}

/**
 * "Credits a month", opening a rough idea of what credits buy: an estimate, as it depends on the model. Emails past the
 * included ones only where they spend credits: a plan with monthly credits and an email limit (emailsSpendCredits).
 */
function CreditsTip({ buy, credits, emails, label = "Credits a month" }: { buy: PlanFacts["creditsBuy"]; credits: number | null; emails: number | null; label?: string }) {
  const also = `screenshots of your app${credits !== null && emails !== null ? ", and emails past those your plan includes" : ""}`;
  const rows: [string, number][] = buy ? [["Answers", buy.answers], ...(buy.changes !== null ? [["Or checked changes", buy.changes] as [string, number]] : [])] : [];
  return (
    <Tip label={label} title={credits !== null && buy ? `${number(credits)} credits buy about` : "What credits buy"}>
      {rows.length > 0 ? (
        <>
          <dl className="grid gap-2 text-sm">
            {rows.map(([label, value]) => (
              <div key={label} className="flex justify-between gap-3">
                <dt className="text-[color:var(--site-ink-soft)]">{label}</dt>
                <dd className="font-bold tabular-nums">{number(value)}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2.5 border-t border-[color:var(--site-line)] pt-2.5 text-xs text-[color:var(--site-ink-soft)]">Estimates. They vary by question and model. Credits also pay for summaries, duplicate detection, {also}.</p>
        </>
      ) : (
        <p className="text-sm text-[color:var(--site-ink-soft)]">Credits pay for Tuti AI&apos;s answers and its checks of the code you ship, summaries, duplicate detection, {also}.</p>
      )}
    </Tip>
  );
}

const PrivateTip = () => (
  <Tip label="Private help center" title="Private help center">
    <p className="text-sm leading-snug text-[color:var(--site-ink-soft)]">Show articles only to groups you choose, like paying customers.</p>
  </Tip>
);

/** A help center row's label with its example address under it, smaller. */
const WithExample = ({ label, example }: { label: string; example: string }) => (
  <span>
    {label}
    <small className="pp-example">{example}</small>
  </span>
);

/** A row's value on one plan: a number or text, or whether the plan has it. */
type Cell = string | boolean;
type Row = { label: ReactNode; cells: Cell[] };

/** The comparison's groups and rows, from each plan's facts. A row no plan has (or whose feature this server lacks) is left out. */
function groups(plans: Plan[]): { title: string; rows: Row[] }[] {
  const row = (label: ReactNode, cell: (facts: PlanFacts, plan: Plan) => Cell): Row => ({ label, cells: plans.map((plan) => cell(plan.facts, plan)) });
  const credited = plans.find(({ facts }) => facts.creditsBuy);
  const extras = [...new Set(plans.flatMap(({ facts }) => facts.extras))];
  return [
    {
      title: "Help center",
      rows: [
        row("Published articles", (facts) => number(facts.articles)),
        row("Versions kept per article", (facts) => number(facts.versions)),
        row(<WithExample label="Your own domain" example="help.yoursite.com" />, (facts) => facts.features.customDomain),
        row(<WithExample label="Subpath on your domain" example="yoursite.com/help" />, (facts) => facts.features.sitePath),
        row(<PrivateTip />, (facts) => facts.features.privatePortal),
      ],
    },
    {
      title: "Tuti AI",
      rows: [
        ...(plans.some(({ facts }) => facts.credits !== null || facts.startCredits !== null)
          ? [row(<CreditsTip buy={credited?.facts.creditsBuy ?? null} credits={credited?.facts.credits ?? null} emails={credited?.facts.emails ?? null} />, (_, plan) => creditsCell(plan))]
          : []),
        row("Answers", (facts) => facts.aiAnswers),
        row("Code changes", (facts) => facts.features.codeChanges),
        row("Fine-tune Code changes", (facts) => facts.features.aiTuning),
      ],
    },
    {
      title: "Inbox",
      rows: [
        row("Emails a month", (facts) => number(facts.emails)),
        row("Inbox history", (facts) => days(facts.historyDays)),
        row("Chat widget", () => true),
        row("Email from your domain", (facts) => facts.features.emailDomain),
      ],
    },
    {
      title: "Feedback",
      rows: [
        row("Boards", (facts) => number(facts.boards)),
        row("Posts and votes", () => "Unlimited"),
        row("Roadmap and changelog", () => true),
        // Changelog emails go only from the team's own domain where the server offers one (EP5).
        row(<WithExample label="Changelog emails" example="updates@yoursite.com" />, (facts) => facts.features.emailDomain),
      ],
    },
    {
      title: "Team",
      rows: [row("Team members", (facts) => number(facts.team)), row("End users", () => "Unlimited"), ...extras.map((extra) => row(extra, (facts) => facts.extras.includes(extra)))],
    },
  ].map((group) => ({ ...group, rows: group.rows.filter(({ cells }) => cells.some((cell) => cell !== false)) }));
}

/** Every feature, plan by plan, a value in each plan's column. On phones each row's label sits above its values, so the plans keep the full width. */
function Comparison({ plans, interval }: { plans: Plan[]; interval: Interval }) {
  const up = (index: number) => (plans[index]?.featured ? "is-up" : undefined);
  return (
    <div role="table" aria-label="Plans compared" className="pp-table">
      {/* The table's own child: it stays in view while the table scrolls under it (sticky, pricing.css). */}
      <div role="row" className="pp-tr pp-thead">
        {/* Hidden on phones but kept for screen readers, so each row's cells still line up with their plan. */}
        <div role="columnheader" />
        {plans.map((plan, index) => {
          const price = perMonth(plan, interval);
          return (
            <div role="columnheader" key={plan.name} className={up(index)}>
              <b className="pp-th-name">{plan.name}</b>
              <span className="pp-th-price">{plan.byQuote ? "By quote" : price === null ? "Free" : `$${price} a month`}</span>
              <a href={inApp(plan.cta.href)} className="site-button">
                {plan.cta.label}
              </a>
            </div>
          );
        })}
      </div>
      {groups(plans).map(({ title, rows }) => (
        <div role="rowgroup" key={title}>
          {/* The group's name in the first column; its other cells are empty, there so the featured plan's strip runs on. */}
          <div role="row" className="pp-tr pp-group">
            <div role="rowheader" className="site-label">
              {title}
            </div>
            {plans.map((plan, index) => (
              <div role="cell" key={plan.name} className={up(index)} />
            ))}
          </div>
          {rows.map(({ label, cells }, rowIndex) => (
            <div role="row" key={rowIndex} className="pp-tr">
              <div role="rowheader">{label}</div>
              {cells.map((cell, index) => (
                <div role="cell" key={index} className={up(index)}>
                  {cell === true ? <Tick label="Included" /> : cell === false ? <NotIncluded /> : cell}
                </div>
              ))}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** A dash that screen readers read as "Not included". */
function NotIncluded() {
  return (
    <span role="img" aria-label="Not included" className="pp-no">
      —
    </span>
  );
}

/** A plan's credits as the card and table show them: a month's, "By quote", the free plan's to start with, or false for none. */
function creditsCell({ byQuote, facts }: Plan): string | false {
  if (byQuote) return "By quote";
  if (facts.credits !== null) return number(facts.credits);
  return facts.startCredits !== null && `${number(facts.startCredits)} to start`;
}
