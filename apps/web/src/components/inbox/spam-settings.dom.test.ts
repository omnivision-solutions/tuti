// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

const mutate = vi.fn<(input: Record<string, unknown>) => Promise<object>>(async () => ({}));
const tryMutate = vi.fn<(input: Record<string, unknown>) => Promise<object>>(async () => ({ spam: true, why: "your rule" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/components/trpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/trpc")>()),
  useTRPCClient: () => ({ spam: { update: { mutate }, try: { mutate: tryMutate } } }),
}));

const { SpamSettings } = await import("./spam-settings");

afterEach(() => document.body.replaceChildren());

const submit = (form: HTMLFormElement) => act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
const sent = () => mutate.mock.calls.map(([input]) => Object.keys(input).filter((key) => key !== "project"));

test("the screen's saves land in the order made: one waits for the one before it, from any card", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  await act(async () =>
    createRoot(box).render(h(SpamSettings, { projectSlug: "acme", settings: { rules: [], allowed: [], guidance: "" }, maxValue: 200, maxGuidance: 500, supportAddress: "", groups: {} })),
  );
  let release!: () => void;
  mutate.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve({}))));
  // The guidance first, held on its way…
  const guidance = box.querySelector<HTMLTextAreaElement>("#spam-guidance")!;
  guidance.value = "SEO pitches are spam";
  await submit(guidance.form!);
  // …then a rule, from another card: it waits.
  const value = box.querySelector<HTMLInputElement>('[aria-label="Value"]')!;
  value.value = "spam.example";
  await submit(value.form!);
  expect(sent()).toEqual([["guidance"]]);
  await act(async () => release());
  expect(sent()).toEqual([["guidance"], ["addRules"]]);
});

test("Try a message waits for a rule still saving: it's tried against the rules as they'll be", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  await act(async () =>
    createRoot(box).render(h(SpamSettings, { projectSlug: "acme", settings: { rules: [], allowed: [], guidance: "" }, maxValue: 200, maxGuidance: 500, supportAddress: "", groups: {} })),
  );
  let release!: () => void;
  mutate.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve({}))));
  // A rule on its way…
  const value = box.querySelector<HTMLInputElement>('[aria-label="Value"]')!;
  value.value = "spam.example";
  await submit(value.form!);
  // …then a message tried, in its dialog: it waits for the rule.
  await act(async () => [...box.querySelectorAll("button")].find((button) => button.textContent === "Try it")!.click());
  const from = document.querySelector<HTMLInputElement>("#spam-try-from")!;
  from.value = "e2e-kim@example.com";
  await submit(from.form!);
  expect(tryMutate).not.toHaveBeenCalled();
  let answer!: () => void;
  tryMutate.mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve({ spam: false, why: "the AI check was 10% sure it's spam" }))));
  await act(async () => release());
  expect(tryMutate).toHaveBeenCalledTimes(1);
  // While the AI is still answering, a rule saved now doesn't wait for it.
  value.value = "junk.example";
  await submit(value.form!);
  expect(mutate).toHaveBeenLastCalledWith(expect.objectContaining({ addRules: [expect.objectContaining({ value: "junk.example" })] }));
  await act(async () => answer());
});

test("a rule on a deleted group reads as deleted, even one keyed like an object's own property", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const rules = ["constructor", "abusers"].map((value, i) => ({ id: `r${i}`, field: "in_group" as const, matcher: "is" as const, value, appliesTo: "everyone" as const, fromReport: false }));
  await act(async () =>
    createRoot(box).render(
      h(SpamSettings, { projectSlug: "acme", settings: { rules, allowed: [], guidance: "" }, maxValue: 200, maxGuidance: 500, supportAddress: "", groups: { abusers: "Abusers" } }),
    ),
  );
  expect(box.textContent).toContain("“constructor” (deleted)");
  expect(box.textContent).toContain("Abusers");
  expect(box.textContent).not.toContain("native code");
});

test("the allowed list takes no new entries: those a project has show with their menu (Remove) alone", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  await act(async () =>
    createRoot(box).render(
      h(SpamSettings, { projectSlug: "acme", settings: { rules: [], allowed: ["e2e-forms@relay.example"], guidance: "" }, maxValue: 200, maxGuidance: 500, supportAddress: "", groups: {} }),
    ),
  );
  const allowed = box.querySelector("#spam-allowed")!.closest("section")!;
  expect(allowed.querySelector("h3")?.textContent).toBe("Allowed 1");
  expect(allowed.querySelectorAll("input, form")).toHaveLength(0);
  expect([...allowed.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"))).toEqual(["Actions for e2e-forms@relay.example"]);
});
