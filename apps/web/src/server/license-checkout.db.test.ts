import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { billingFile, FAKE_STRIPE_PRICES, type FakeStripeEvent, startStripeFake, type StripeFake } from "@tuti/testkit";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import LicensePage from "@/app/app/(account-pages)/license/page";
import { POST as webhook } from "@/app/api/stripe/webhook/route";
import { EmptyState } from "@/components/empty-state";
import { testLicensePrivateKey } from "@/test/license";

import { callerAs } from "@/test/helpers";
import { said } from "@/test/team";

import { installationId, licenseClaimHash } from "./license";
import { refreshLicense } from "./license-server";

/**
 * Self-hosted licences bought on tuti.so/app/license (docs/plan.md, Licences): Stripe Checkout for the
 * project on the installation the link names, on while its subscription is live.
 */

let stripe: StripeFake;
let ids: { installation: string; project: string };

beforeAll(async () => {
  stripe = await startStripeFake();
});
afterAll(() => stripe.close());
beforeEach(() => {
  for (const [name, value] of Object.entries({ ...stripe.env, BILLING_CONFIG: billingFile(), LICENSE_PRIVATE_KEY: testLicensePrivateKey, APP_URL: "https://app.tuti.example" })) {
    vi.stubEnv(name, value);
  }
  ids = { installation: `inst-${randomUUID()}`, project: `proj-${randomUUID()}` };
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const deliver = async (...events: FakeStripeEvent[]) => {
  for (const { body, headers } of events) {
    expect((await webhook(new Request("https://app.tuti.example/api/stripe/webhook", { method: "POST", body, headers }))).status).toBe(200);
  }
};

/** Buy (licenseCheckout.start), signed out: Stripe's checkout page (`url`), or why not (`error`). */
async function buy(interval: "month" | "year" = "month", claim?: string) {
  return said((await callerAs(null)).licenseCheckout.start({ installation: ids.installation, projectId: ids.project, interval, ...(claim && { claim }) }));
}

/** Buys the licence and pays for it; returns its subscription. */
async function bought(): Promise<string> {
  await buy();
  const session = stripe.sessions.at(-1)!;
  await deliver(...stripe.pay(session.id));
  return session.subscription!;
}

const license = () => prisma.license.findUnique({ where: { installationId_projectId: { installationId: ids.installation, projectId: ids.project } } });
/** The installation's first renewal (with its licenseSecret, `secret`): a key, or why not. */
const claim = (secret?: string) => refreshLicense({ ...ids, token: null, requestId: randomUUID(), claim: secret });

test("bought with Stripe Checkout at the add-on's monthly price: once paid, the installation's renewals get keys", async () => {
  expect(await buy()).toEqual({ url: stripe.sessions.at(-1)!.url });
  const session = stripe.sessions.at(-1)!;
  expect(session).toMatchObject({ mode: "subscription", price: FAKE_STRIPE_PRICES.STRIPE_PRICE_BADGE_MONTHLY.id, metadata: { licenseInstallation: ids.installation, licenseProject: ids.project } });
  expect(await claim()).toEqual({ error: "not_licensed" });

  await deliver(...stripe.pay(session.id));
  expect(await license()).toMatchObject({ active: true, stripeSubscriptionId: session.subscription });
  expect(await claim()).toMatchObject({ key: expect.any(String) });
  // Its buyer may have several: Stripe's portal says which project and installation this one is for.
  expect(stripe.subscriptions.get(session.subscription!)!.description).toBe(`Tuti licence for project ${ids.project} on installation ${ids.installation}`);
  // A licence's invoice gives no credits: it's no project's plan here.
  expect(await prisma.creditGrant.count({ where: { stripeInvoiceId: { not: null } } })).toBe(0);
});

test("or yearly, at the add-on's yearly price; without that price, a yearly one isn't sold", async () => {
  await buy("year");
  const session = stripe.sessions.at(-1)!;
  expect(session).toMatchObject({ price: FAKE_STRIPE_PRICES.STRIPE_PRICE_BADGE_YEARLY.id, metadata: { licenseInstallation: ids.installation } });
  await deliver(...stripe.pay(session.id));
  expect(await license()).toMatchObject({ active: true, stripeSubscriptionId: session.subscription });

  ids.project = `proj-${randomUUID()}`;
  vi.stubEnv("BILLING_CONFIG", billingFile(({ badge }) => { delete badge!.year; }));
  const sessions = stripe.sessions.length;
  expect(await buy("year")).toEqual({ error: "To buy one, email hello@tuti.so with both IDs." });
  expect(stripe.sessions.length).toBe(sessions);
});

test("cancelled in Stripe, renewals are refused, so the key lapses; bought again, it's back", async () => {
  const subscription = await bought();
  await deliver(stripe.update(subscription, { status: "canceled" }));
  expect(await license()).toMatchObject({ active: false });
  expect(await claim()).toEqual({ error: "not_licensed" });

  const again = await bought();
  expect(await license()).toMatchObject({ active: true, stripeSubscriptionId: again });
});

test("not sold twice: a licence that's on is refused instead of Stripe (the page, refreshed, says it's licensed)", async () => {
  await bought();
  const sessions = stripe.sessions.length;
  expect(await buy()).toEqual({ error: "This project is licensed." });
  expect(stripe.sessions.length).toBe(sessions);
});

test("a second live subscription for it (two checkouts paid at once) changes nothing, and ending it leaves the licence on", async () => {
  await buy();
  await buy();
  const [first, second] = stripe.sessions.slice(-2);
  await deliver(...stripe.pay(first!.id), ...stripe.pay(second!.id));
  expect(await license()).toMatchObject({ active: true, stripeSubscriptionId: first!.subscription });
  await deliver(stripe.update(second!.subscription!, { status: "canceled" }));
  expect(await license()).toMatchObject({ active: true });
});

test("activated by hand, then paid for: the subscription holds it from then on", async () => {
  await prisma.license.create({ data: { installationId: ids.installation, projectId: ids.project, active: false } });
  const subscription = await bought();
  expect(await license()).toMatchObject({ active: true, stripeSubscriptionId: subscription });
});

test.each(["refund", "dispute"] as const)("its month's charge (%s) ends the subscription, and the licence with it: renewals are refused", async (how) => {
  const subscription = await bought();
  const [invoice] = [...stripe.invoices.values()].filter((each) => each.parent.subscription_details.subscription === subscription);
  await deliver(stripe[how](stripe.chargeFor(invoice!.id).id));
  expect(stripe.subscriptions.get(subscription)!.status).toBe("canceled");
  expect(await license()).toMatchObject({ active: false });
  expect(await claim()).toEqual({ error: "not_licensed" });
});

test("bought from an installation's link, only that installation (which has the secret behind the link's claim) can claim it first", async () => {
  const secret = randomUUID();
  await buy("month", licenseClaimHash(secret));
  const session = stripe.sessions.at(-1)!;
  expect(session.metadata).toMatchObject({ licenseClaim: licenseClaimHash(secret) });
  await deliver(...stripe.pay(session.id));

  // Knowing the ids isn't enough.
  expect(await claim()).toEqual({ error: "in_use" });
  expect(await claim(randomUUID())).toEqual({ error: "in_use" });
  // Its answer lost, the installation's retry (same request id, with the secret) gets it again.
  const requestId = randomUUID();
  const first = await refreshLicense({ ...ids, token: null, requestId, claim: secret });
  expect(first).toMatchObject({ key: expect.any(String) });
  expect(await refreshLicense({ ...ids, token: null, requestId, claim: secret })).toMatchObject({ token: (first as { token: string }).token });
  expect(await refreshLicense({ ...ids, token: null, requestId })).toEqual({ error: "in_use" });
});

test("cancelled, then bought again from a link without a claim (an older release's), it keeps the claim it had", async () => {
  const secret = randomUUID();
  await buy("month", licenseClaimHash(secret));
  const session = stripe.sessions.at(-1)!;
  await deliver(...stripe.pay(session.id));
  await deliver(stripe.update(session.subscription!, { status: "canceled" }));
  expect(await license()).toMatchObject({ active: false });

  await bought();
  expect(await license()).toMatchObject({ active: true, claimHash: licenseClaimHash(secret) });
  expect(await claim()).toEqual({ error: "in_use" });
  expect(await claim(secret)).toMatchObject({ key: expect.any(String) });
});

test("a link whose claim isn't one (not a hash, or cut short) is sent back to Tuti, not round to the same buy form again", async () => {
  // Paid with a claim no installation can match, the licence could never be claimed.
  for (const claim of ["not a claim", licenseClaimHash(randomUUID()).slice(0, -1)]) {
    const sessions = stripe.sessions.length;
    expect(await buy("month", claim)).toEqual({ error: "Open this page from your Tuti" });
    expect(stripe.sessions.length).toBe(sessions);
    const page = (await LicensePage({ params: Promise.resolve({}), searchParams: Promise.resolve({ ...ids, claim }) } as PageProps<"/app/license">)) as React.ReactElement<
      React.ComponentProps<typeof EmptyState>
    >;
    expect(page.type).toBe(EmptyState);
    expect(page.props.title).toBe("Open this page from your Tuti");
  }
});

test("Tuti's cloud sells and renews no licence for itself: hiding the badge there is the add-on on a paid plan", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  ids.installation = await installationId();
  const sessions = stripe.sessions.length;
  expect(await buy()).toEqual({ error: "Licences are for self-hosted Tuti" });
  expect(stripe.sessions.length).toBe(sessions);
  // Nor one activated by hand.
  await prisma.license.create({ data: { installationId: ids.installation, projectId: ids.project } });
  expect(await claim()).toEqual({ error: "not_licensed" });
  expect(await license()).toMatchObject({ generation: 0 });
});

test("at most 20 checkouts in any minute across everyone (the page is public): more are asked to try again in a moment", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const at = (seconds: number) => vi.setSystemTime(start + seconds * 1000);
  // A minute after the other tests' checkouts.
  const start = Date.now() + 61_000;
  const buyOne = () => {
    ids.project = `proj-${randomUUID()}`;
    return buy();
  };
  try {
    const sessions = stripe.sessions.length;
    at(0);
    expect(await buyOne()).toHaveProperty("url");
    at(50);
    for (let i = 0; i < 19; i++) {
      expect(await buyOne()).toHaveProperty("url");
    }
    expect(await buyOne()).toEqual({ error: "Couldn't open Stripe's checkout. Try again in a moment." });
    // A minute after the first: only its place is free again, as the other 19 are still in the last minute.
    at(61);
    expect(await buyOne()).toHaveProperty("url");
    expect(await buyOne()).toEqual({ error: "Couldn't open Stripe's checkout. Try again in a moment." });
    expect(stripe.sessions.length).toBe(sessions + 21);
  } finally {
    vi.useRealTimers();
  }
});

test("not sold monthly, without Stripe, or for ids that aren't ones, nothing is sold, and the buyer is told why", async () => {
  const sessions = stripe.sessions.length;
  const unsold = { error: "To buy one, email hello@tuti.so with both IDs." };
  vi.stubEnv("BILLING_CONFIG", billingFile(({ badge }) => { delete badge!.month; }));
  expect(await buy()).toEqual(unsold);
  vi.stubEnv("BILLING_CONFIG", billingFile());
  vi.stubEnv("STRIPE_SECRET_KEY", "");
  expect(await buy()).toEqual(unsold);
  vi.stubEnv("STRIPE_SECRET_KEY", stripe.env.STRIPE_SECRET_KEY!);
  ids.project = "not an id";
  expect(await buy()).toEqual({ error: "Open this page from your Tuti" });
  expect(stripe.sessions.length).toBe(sessions);
});

test("the licence page says what a licence costs as sold, and names no price where none is set", async () => {
  const text = async () =>
    renderToStaticMarkup(
      (await LicensePage({ params: Promise.resolve({}), searchParams: Promise.resolve({ ...ids }) } as PageProps<"/app/license">)) as React.ReactElement,
    );
  expect(await text()).toContain("portal, for $49 a month.");
  vi.stubEnv("BILLING_CONFIG", billingFile(({ badge }) => { badge!.year!.perMonth = 39; delete badge!.month; }));
  expect(await text()).toContain("portal, for $39 a month, billed yearly.");
  vi.stubEnv("BILLING_CONFIG", "");
  const page = await text();
  expect(page).toContain("hides &quot;Powered by tuti&quot; on one project&#x27;s portal. It&#x27;s for");
  expect(page).not.toContain("$0");
});
