import type { Metadata } from "next";
import { planDisplay } from "@tuti/shared";

import { EmptyState } from "@/components/empty-state";
import { Pane, PaneBody, PaneHeader, PaneLayout } from "@/components/pane";
import { PlanLicenses } from "@/components/plan-licenses";
import { serverCaller } from "@/server/trpc/server";

export const metadata: Metadata = { title: "Licenses" };

/** Where a license's source is named for people. */
const SOURCES: Record<string, string> = { appsumo: "AppSumo", tuti: "Tuti" };

/**
 * The account's plan licenses (docs/plan.md, Plan licenses): lifetime deals redeemed to it (AppSumo's redeem page comes
 * here), each assigned to one project its holder owns or administers, whose plan it gives.
 */
export default async function LicensesPage() {
  const { licenses, projects } = await (await serverCaller("/app/auth/sign-in?next=/app/licenses")).account.licenses({});
  return (
    <PaneLayout>
      <Pane aria-label="Licenses">
        <PaneHeader title="Licenses" />
        <PaneBody className="p-4 @min-[48rem]/app:px-6 @min-[48rem]/app:py-7">
          <div className="mx-auto flex max-w-3xl flex-col gap-4">
            {licenses.length === 0 ? (
              <EmptyState title="No licenses yet" description="Redeem one from your AppSumo account." />
            ) : (
              <PlanLicenses
                licenses={licenses.map((license) => ({
                  id: license.id,
                  source: SOURCES[license.source] ?? license.source,
                  key: license.externalKey,
                  plan: planDisplay(license.plan).name,
                  revoked: license.revoked,
                  project: license.project,
                }))}
                projects={projects}
              />
            )}
          </div>
        </PaneBody>
      </Pane>
    </PaneLayout>
  );
}
