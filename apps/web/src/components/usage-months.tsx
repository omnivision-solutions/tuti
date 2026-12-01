import { creditsEnabled } from "@tuti/shared";

import { SettingBlock, SettingsCard } from "@/components/settings-card";
import { AI_FEATURE_NAMES, costOf, count, credits, money } from "@/lib/usage-format";
import type { inferRouterOutputs } from "@trpc/server";

import type { AppRouter } from "@/server/trpc/router";

const monthName = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en", { month: "long", year: "numeric", timeZone: "UTC" });

/** What the project's AI use cost each month (UTC), a row a feature (usage.get's months): on Settings → Billing. */
export function UsageMonths({ months }: { months: inferRouterOutputs<AppRouter>["usage"]["get"]["months"] }) {
  // With credits on, the team sees what it was charged, not what the models cost the server.
  const inCredits = creditsEnabled();

  return (
    <div id="usage" className="flex scroll-mt-8 flex-col gap-7">
      {months.length === 0 ? (
        <SettingsCard title="Usage">
          <SettingBlock>
            <p className="text-muted-foreground">No usage yet.</p>
          </SettingBlock>
        </SettingsCard>
      ) : (
        months.map((month) => {
          // Emails paid with credits are a row of their own: not AI requests.
          const emails = month.features.find((feature) => feature.feature === "emails")?.requests ?? 0;
          return (
          <SettingsCard
            key={month.month}
            title={`Usage · ${monthName(month.month)}`}
            // The table has the requests and tokens (on phones, under the requests); the line says only what it doesn't.
            description={
              [
                month.unpriced > 0 && `${count(month.unpriced)} AI ${month.unpriced === 1 ? "request" : "requests"} without a price from the provider${inCredits ? ", charged no credits" : ""}`,
                emails > 0 && `${count(emails)} ${emails === 1 ? "email" : "emails"} past the plan's`,
              ]
                .filter(Boolean)
                .join("; ") || undefined
            }
            action={<span className="shrink-0 text-sm font-medium tabular-nums">{"credits" in month ? `${credits(month.credits)} credits` : money(month.cost)}</span>}
          >
            <table className="w-full text-sm" aria-label={`Use in ${monthName(month.month)}`}>
              <thead className="text-left text-xs text-muted-foreground">
                <tr className="*:px-4 *:pt-3 *:pb-1 *:font-medium @min-[34rem]/settings:*:px-5">
                  <th>Feature</th>
                  <th className="text-right">Requests or emails</th>
                  <th className="hidden text-right sm:table-cell">Tokens</th>
                  <th className="text-right">{inCredits ? "Credits" : "Cost"}</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {month.features.map((feature) => (
                  <tr key={feature.feature} className="*:px-4 *:py-3 @min-[34rem]/settings:*:px-5">
                    <td className="font-medium">{AI_FEATURE_NAMES[feature.feature] ?? feature.feature}</td>
                    <td className="text-right tabular-nums">
                      {count(feature.requests)}
                      {/* Phones hide the Tokens column: its number goes under the requests. */}
                      <span className="block text-xs text-muted-foreground sm:hidden">{count(feature.inputTokens + feature.outputTokens)} tokens</span>
                    </td>
                    <td className="hidden text-right tabular-nums sm:table-cell">{count(feature.inputTokens + feature.outputTokens)}</td>
                    <td className="text-right tabular-nums">{"credits" in feature ? credits(feature.credits) : costOf(feature)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </SettingsCard>
          );
        })
      )}
    </div>
  );
}
