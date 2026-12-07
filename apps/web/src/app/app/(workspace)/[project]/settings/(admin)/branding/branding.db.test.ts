import { prisma } from "@tuti/db";
import { billingFile, FAKE_STRIPE_KEY, FAKE_STRIPE_WEBHOOK_SECRET } from "@tuti/testkit";
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { PoweredByAddOn, PoweredBySettings } from "@/components/branding-settings";
import { actAs, createProject, signUp } from "@/test/helpers";

import BrandingPage from "./page";

let slug: string;
let projectId: string;
beforeEach(async () => {
  const owner = await signUp("Owner");
  ({ slug, id: projectId } = await createProject(owner));
  actAs(owner);
});
afterEach(() => vi.unstubAllEnvs());

/** The element `type` in a tree of React elements, as the page returns it (nothing rendered). */
function find(node: ReactNode, type: unknown): ReactElement<Record<string, unknown>> | null {
  if (!isValidElement<{ children?: ReactNode }>(node)) {
    return null;
  }
  if (node.type === type) {
    return node as ReactElement<Record<string, unknown>>;
  }
  for (const child of Children.toArray(node.props.children)) {
    const found = find(child, type);
    if (found) {
      return found;
    }
  }
  return null;
}

const page = () => BrandingPage({ params: Promise.resolve({ project: slug }) } as PageProps<"/app/[project]/settings/branding">);

/** "Powered by tuti" where plans are sold, as the page gives it the add-on. */
const addOn = async () => find(await page(), PoweredByAddOn)!.props.plan as { addOn: boolean; perMonth: number | null; paid: boolean; licensed: string | null };

/** The row as it renders, its line read. */
const row = async () =>
  renderToStaticMarkup(find(await page(), PoweredByAddOn)!).replaceAll("&#x27;", "'").replaceAll("&quot;", '"');

test("where plans are sold, Powered by tuti quotes the add-on as billed on the project's plan, or what it starts at on the default plan; none where it can't be bought", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile(({ badge }) => { badge!.year!.perMonth = 39; }));
  // Plans not sold on this server (no Stripe): nothing to buy.
  expect((await addOn()).perMonth).toBeNull();
  vi.stubEnv("STRIPE_SECRET_KEY", FAKE_STRIPE_KEY);
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", FAKE_STRIPE_WEBHOOK_SECRET);
  expect(await addOn()).toEqual({ addOn: false, perMonth: 49, paid: false, licensed: null });
  expect(await row()).toContain("$49 a month to hide, on a paid plan.");
  await prisma.project.update({ where: { id: projectId }, data: { plan: "pro", planInterval: "year", planStatus: "active" } });
  expect(await addOn()).toEqual({ addOn: false, perMonth: 39, paid: true, licensed: null });
  expect(await row()).toContain("$39 a month to hide.");
  // Not sold for a yearly plan: no price; one already on still says it hides the badge (switched back on, it goes).
  vi.stubEnv("BILLING_CONFIG", billingFile(({ badge }) => { badge!.year!.sold = false; }));
  expect((await addOn()).perMonth).toBeNull();
  expect(await row()).toContain("Can't be hidden on this plan.");
  await prisma.project.update({ where: { id: projectId }, data: { badgeAddOn: true, poweredBy: false } });
  expect(await row()).toContain("Hidden with the add-on on this project's plan.");
});

test("a project on a plan license buys the add-on on its own, billed monthly where it's sold so; a deactivated license can't", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  vi.stubEnv("STRIPE_SECRET_KEY", FAKE_STRIPE_KEY);
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", FAKE_STRIPE_WEBHOOK_SECRET);
  const holder = (await prisma.teamMember.findFirstOrThrow({ where: { projectId }, select: { userId: true } })).userId;
  const license = await prisma.planLicense.create({
    data: { source: "tuti", externalKey: crypto.randomUUID(), plan: "pro", userId: holder, projectId, claimedAt: new Date(), assignedAt: new Date() },
  });
  await prisma.project.update({ where: { id: projectId }, data: { plan: "pro" } });
  expect(await addOn()).toEqual({ addOn: false, perMonth: 49, paid: true, licensed: "monthly" });
  expect(await row()).toContain("$49 a month to hide, billed monthly.");
  // With a subscription too, the add-on bills on it (plan.badge), as any plan's.
  await prisma.project.update({ where: { id: projectId }, data: { planStatus: "active", planInterval: "month" } });
  expect(await addOn()).toEqual({ addOn: false, perMonth: 49, paid: true, licensed: null });
  await prisma.project.update({ where: { id: projectId }, data: { planStatus: null, planInterval: null } });
  await prisma.planLicense.update({ where: { id: license.id }, data: { revokedAt: new Date() } });
  expect((await addOn()).perMonth).toBeNull();
});

test("a licensed project's Powered by tuti says until when, the day first", () => {
  const html = renderToStaticMarkup(
    createElement(PoweredBySettings, { projectSlug: slug, poweredBy: false, licensedUntil: new Date("2026-11-17T12:00:00Z"), buyLicenseUrl: "https://tuti.example/app/license" }),
  );
  expect(html).toContain("Licensed until 17 November 2026.");
});
