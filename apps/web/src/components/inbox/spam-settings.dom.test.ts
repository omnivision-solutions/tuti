// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

const mutate = vi.fn<(input: Record<string, unknown>) => Promise<object>>(async () => ({}));
const messagesQuery = vi.fn<(input: Record<string, unknown>) => Promise<object>>(async () => ({ messages: [] }));
const tryMutate = vi.fn<(input: Record<string, unknown>) => Promise<object>>(async () => ({ spam: true, why: "your rule" }));
const client = { spam: { update: { mutate }, try: { mutate: tryMutate }, messages: { query: messagesQuery } } };
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/app/acme/settings/spam" }));
vi.mock("@/components/trpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/trpc")>()),
  // One client, as the app's provider gives: a new one each render would refetch Test a message's list each time.
  useTRPCClient: () => client,
}));

const { SpamSettings, SpamTest } = await import("./spam-settings");
const { SettingsPane } = await import("@/components/settings-pane");

/** The page as its route renders it: Test a message in SettingsPane's header, the cards under it (one queue for their saves, SettingsPane's). */
const page = ({ supportAddress, ...props }: Parameters<typeof SpamSettings>[0] & { supportAddress: string }) =>
  h(SettingsPane, { title: "Spam filter", actions: h(SpamTest, { projectSlug: props.projectSlug, supportAddress }), children: h(SpamSettings, props) });

afterEach(() => document.body.replaceChildren());

const submit = (form: HTMLFormElement) => act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
const sent = () => mutate.mock.calls.map(([input]) => Object.keys(input).filter((key) => key !== "project"));

test("the screen's saves land in the order made: one waits for the one before it, from any card", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  await act(async () =>
    createRoot(box).render(page({ projectSlug: "acme", settings: { rules: [], allowed: [], guidance: "" }, maxValue: 200, maxGuidance: 500, supportAddress: "", groups: {} })),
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

test("Test a message waits for a rule still saving: it's tried against the rules as they'll be", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  await act(async () =>
    createRoot(box).render(page({ projectSlug: "acme", settings: { rules: [], allowed: [], guidance: "" }, maxValue: 200, maxGuidance: 500, supportAddress: "", groups: {} })),
  );
  let release!: () => void;
  mutate.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve({}))));
  // A rule on its way…
  const value = box.querySelector<HTMLInputElement>('[aria-label="Value"]')!;
  value.value = "spam.example";
  await submit(value.form!);
  // …then a message tried, in its dialog: it waits for the rule.
  await act(async () => [...box.querySelectorAll("button")].find((button) => button.textContent === "Test a message")!.click());
  await act(async () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Write your own")!.click());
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
      page({ projectSlug: "acme", settings: { rules, allowed: [], guidance: "" }, maxValue: 200, maxGuidance: 500, supportAddress: "", groups: { abusers: "Abusers" } }),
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
      page({ projectSlug: "acme", settings: { rules: [], allowed: ["e2e-forms@example.com"], guidance: "" }, maxValue: 200, maxGuidance: 500, supportAddress: "", groups: {} }),
    ),
  );
  const allowed = box.querySelector("#spam-allowed")!.closest("section")!;
  expect(allowed.querySelector("h2")?.textContent).toBe("Allowed 1");
  expect(allowed.querySelectorAll("input, form")).toHaveLength(0);
  expect([...allowed.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"))).toEqual(["Actions for e2e-forms@example.com"]);
});

test("past 10 rules the list shows the newest 8 with Show all, and Find narrows it to the rules that read as typed", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  // Newest first, as spam.get sends them: 12 addresses, the last 4 with gmail in them, one from a report.
  const rules = Array.from({ length: 12 }, (_, i) => ({
    id: `r${i}`,
    field: "sender_address" as const,
    matcher: "is" as const,
    value: i < 8 ? `e2e-${i}@example.com` : `e2e-gmail-${i}@example.com`,
    appliesTo: "everyone" as const,
    fromReport: i === 3,
  }));
  const root = createRoot(box);
  const show = (shown: typeof rules) =>
    act(async () => root.render(page({ projectSlug: "acme", settings: { rules: shown, allowed: [], guidance: "" }, maxValue: 200, maxGuidance: 500, supportAddress: "", groups: {} })));
  await show(rules);
  const listed = () => [...box.querySelectorAll('[aria-label="Block rules"] li')].map((li) => li.querySelector("span")!.textContent);
  const status = () => box.querySelector('[role="status"]')!.textContent;
  const type = (text: string) =>
    act(async () => {
      const find = box.querySelector<HTMLInputElement>('[aria-label="Find a rule"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(find, text);
      find.dispatchEvent(new Event("input", { bubbles: true }));
    });
  expect(listed()).toEqual(rules.slice(0, 8).map((rule) => `Sender address · is · ${rule.value}${rule.fromReport ? " · from a report" : ""}`));
  // Find reads the field, the value and what's muted, in any case; the count says how many of all.
  await type("GMAIL");
  expect(listed()).toHaveLength(4);
  expect(status()).toBe("4 of 12");
  await type("from a report");
  expect(listed()).toEqual(["Sender address · is · e2e-3@example.com · from a report"]);
  // The row's " · " typed in, or not.
  await type("is · e2e-3");
  expect(listed()).toHaveLength(1);
  await type("zebra");
  expect(listed()).toEqual([]);
  expect(box.textContent).toContain("No rules match “zebra”");
  // Cleared, the newest 8 again; Show all lists the rest.
  await type("");
  expect(listed()).toHaveLength(8);
  await act(async () => [...box.querySelectorAll("button")].find((button) => button.textContent === "Show all 12")!.click());
  expect(listed()).toHaveLength(12);
  // Focus on the first rule it brought (the button is gone).
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Actions for Sender address is e2e-gmail-8@example.com");
  expect([...box.querySelectorAll("button")].some((button) => button.textContent?.startsWith("Show all"))).toBe(false);
  // Down to 10 rules Find goes, and what was typed with it: past 10 again, the newest 8 and an empty Find.
  await type("gmail");
  await show(rules.slice(2));
  await show(rules);
  expect(box.querySelector<HTMLInputElement>('[aria-label="Find a rule"]')!.value).toBe("");
  expect(listed()).toHaveLength(8);
});

test("up to 10 rules: every one listed, no Find", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const rules = Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, field: "sender_domain" as const, matcher: "is" as const, value: `e2e-${i}.example`, appliesTo: "everyone" as const, fromReport: false }));
  await act(async () =>
    createRoot(box).render(page({ projectSlug: "acme", settings: { rules, allowed: [], guidance: "" }, maxValue: 200, maxGuidance: 500, supportAddress: "", groups: {} })),
  );
  expect(box.querySelectorAll('[aria-label="Block rules"] li')).toHaveLength(10);
  expect(box.querySelector('[aria-label="Find a rule"]')).toBeNull();
});

test("a picked email that failed DMARC shows by its address, says so, and is tried with its DMARC result", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const forged = { number: 5, name: "Stripe Billing", sender: "e2e-forged@example.com", to: [], dmarc: "fail", subject: "Invoice", text: "Pay now", createdAt: new Date().toISOString() };
  messagesQuery.mockResolvedValueOnce({ messages: [forged] });
  await act(async () =>
    createRoot(box).render(page({ projectSlug: "acme", settings: { rules: [], allowed: [], guidance: "" }, maxValue: 200, maxGuidance: 500, supportAddress: "e2e-support@example.com", groups: {} })),
  );
  await act(async () => [...box.querySelectorAll("button")].find((button) => button.textContent === "Test a message")!.click());
  // The list comes once its query answers.
  const row = await vi.waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>('[aria-label="Messages"] button');
    if (!button) throw new Error("No messages listed yet");
    return button;
  });
  expect(row.textContent).toContain("e2e-forged@example.com");
  expect(row.textContent).not.toContain("Stripe Billing");
  await act(async () => row.click());
  expect(document.body.textContent).toContain("Picked from Inbox · sender not verified");
  await submit(document.querySelector<HTMLInputElement>("#spam-try-from")!.form!);
  // Sent by Bcc (no To or Cc): tried with none, not the team's address (a "Sent to" rule didn't see one).
  expect(document.querySelector<HTMLInputElement>("#spam-try-to")!.value).toBe("");
  expect(tryMutate).toHaveBeenLastCalledWith(expect.objectContaining({ sender: "e2e-forged@example.com", name: "Stripe Billing", dmarc: "fail", to: [] }));
  // Only its name changed (and a space), it's still this sender's email: its DMARC result goes with it.
  const from = document.querySelector<HTMLInputElement>("#spam-try-from")!;
  from.value = "Stripe <E2E-forged@example.com> ";
  await submit(from.form!);
  expect(tryMutate).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Stripe", dmarc: "fail" }));
  // Its address changed, it's another sender's email: their DMARC isn't this one's.
  from.value = "e2e-other@example.com";
  await submit(from.form!);
  expect(tryMutate.mock.lastCall![0]).not.toHaveProperty("dmarc");
});

test("a picked email with several recipients and quotes in its name is tried with each recipient and its sender", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const message = { number: 6, name: 'Kim "K" Lee', sender: "e2e-kim@example.com", to: ["e2e-a@example.com", "e2e-b@example.com"], dmarc: "pass", subject: "Hi", text: "Hello", createdAt: new Date().toISOString() };
  messagesQuery.mockResolvedValueOnce({ messages: [message] });
  await act(async () =>
    createRoot(box).render(page({ projectSlug: "acme", settings: { rules: [], allowed: [], guidance: "" }, maxValue: 200, maxGuidance: 500, supportAddress: "e2e-support@example.com", groups: {} })),
  );
  await act(async () => [...box.querySelectorAll("button")].find((button) => button.textContent === "Test a message")!.click());
  const row = await vi.waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>('[aria-label="Messages"] button');
    if (!button) throw new Error("No messages listed yet");
    return button;
  });
  await act(async () => row.click());
  // Shown without its quotes, so From reads as a name and an address; sent as it came while From is as shown.
  expect(document.querySelector<HTMLInputElement>("#spam-try-from")!.value).toBe("Kim K Lee <e2e-kim@example.com>");
  expect(document.querySelector<HTMLInputElement>("#spam-try-to")!.value).toBe("e2e-a@example.com, e2e-b@example.com");
  await submit(document.querySelector<HTMLInputElement>("#spam-try-from")!.form!);
  expect(tryMutate).toHaveBeenLastCalledWith(expect.objectContaining({ sender: "e2e-kim@example.com", name: 'Kim "K" Lee', to: ["e2e-a@example.com", "e2e-b@example.com"] }));
});

test("Test a message's list loads as placeholder rows under its folder, the one picked, and again on switching, from the top", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const answers: ((value: object) => void)[] = [];
  messagesQuery.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
  await act(async () =>
    createRoot(box).render(page({ projectSlug: "acme", settings: { rules: [], allowed: [], guidance: "" }, maxValue: 200, maxGuidance: 500, supportAddress: "", groups: {} })),
  );
  await act(async () => [...box.querySelectorAll("button")].find((button) => button.textContent === "Test a message")!.click());
  const list = () => document.querySelector('[aria-label="Messages"]')!;
  const folder = () => document.querySelector<HTMLInputElement>('[name="spam-try-folder"]:checked')!.value;
  const placeholders = () => list().querySelectorAll('li[aria-hidden="true"]').length;
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  expect([folder(), placeholders(), list().getAttribute("aria-busy")]).toEqual(["inbox", 5, "true"]);
  const email = { number: 1, name: "Kim", sender: "e2e-kim@example.com", to: [], dmarc: "pass", subject: "Hi", text: "Hello", createdAt: new Date().toISOString() };
  await act(async () => answers[0]!({ messages: [email] }));
  expect([placeholders(), list().querySelectorAll("button").length]).toEqual([0, 1]);
  // Scrolled down Inbox's list, Spam's starts at its top.
  const scroller = list().parentElement!;
  scroller.scrollTop = 120;
  await act(async () => document.querySelector<HTMLInputElement>('[name="spam-try-folder"][value="spam"]')!.click());
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  expect([folder(), placeholders(), list().querySelectorAll("button").length, scroller.scrollTop]).toEqual(["spam", 5, 0, 0]);
  messagesQuery.mockReset();
  messagesQuery.mockResolvedValue({ messages: [] });
});
