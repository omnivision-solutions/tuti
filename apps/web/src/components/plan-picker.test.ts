// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

import type { PlanFacts, PricingPlan } from "@/lib/pricing-plans";

// Refused, so the test's page doesn't go to Stripe's.
const subscribe = vi.hoisted(() => vi.fn(() => Promise.reject(new Error("refused"))));
vi.mock("@/components/trpc", () => ({ useTRPCClient: () => ({ plan: { subscribe: { mutate: subscribe } } }), errorMessage: () => "Refused" }));

const { PlanPicker } = await import("./plan-picker");

const facts: PlanFacts = {
  credits: 1000,
  startCredits: null,
  creditsBuy: null,
  articles: null,
  versions: 5,
  boards: 5,
  emails: 10_000,
  historyDays: 30,
  team: null,
  aiAnswers: true,
  features: { customDomain: true, sitePath: false, privatePortal: false, codeChanges: true, aiTuning: false, emailDomain: false },
  extras: [],
};
const plan = (key: string, price: PricingPlan["price"]): PricingPlan & { facts: PlanFacts } => ({
  key,
  name: key[0]!.toUpperCase() + key.slice(1),
  price,
  highlights: [],
  features: [],
  cta: { label: "Start", href: "/app/auth/sign-up" },
  facts,
});

test("a plan sold only yearly is shown and bought yearly while Monthly is picked", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  await act(async () => {
    createRoot(root).render(h(PlanPicker, { projectSlug: "acme", current: "free", pricingPage: null, plans: [plan("free", null), plan("pro", { month: null, year: 32 })] }));
  });
  expect(root.querySelector<HTMLInputElement>('input[value="month"]')?.checked).toBe(true);
  expect(root.textContent).toContain("$384 billed yearly");
  const upgrade = [...root.querySelectorAll("button")].find((button) => button.textContent === "Upgrade to Pro")!;
  await act(async () => upgrade.click());
  expect(subscribe).toHaveBeenCalledWith({ project: "acme", plan: "pro", interval: "year" });
});

test.each([
  ["a plan's numbers read as one line each, in lower case after the number like the others: 1,000 credits a month", "credits a month", facts],
  ["the free plan's credits to start read in lower case too", "credits to start", { ...facts, credits: null, startCredits: 100 }],
])("%s", async (_, label, freeFacts) => {
  const root = document.createElement("div");
  document.body.append(root);
  const free = { ...plan("free", null), facts: freeFacts };
  await act(async () => {
    createRoot(root).render(h(PlanPicker, { projectSlug: "acme", current: "free", pricingPage: null, plans: [free, plan("pro", { month: 39, year: 32 })] }));
  });
  const labels = [...root.querySelectorAll("dt")].map((dt) => dt.textContent);
  expect(labels).toContain(label);
  expect(labels).not.toContain(label[0]!.toUpperCase() + label.slice(1));
});
