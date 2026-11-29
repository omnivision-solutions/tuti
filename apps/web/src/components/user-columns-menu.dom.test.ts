// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

const update = vi.fn();
const client = { project: { update: { mutate: update } } };
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
// One router for the page, as Next's: the same object on every render.
const router = { refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

const { UserColumnsMenu } = await import("./user-columns-menu");

/** Users' Columns: each tick saves the whole list (project.update), one save after another. */

const roots: Root[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  document.body.replaceChildren();
  vi.clearAllMocks();
});

test("two columns ticked quickly, the first still saving: saved one after the other, the second with both", async () => {
  const answers: (() => void)[] = [];
  update.mockImplementation(() => new Promise<void>((resolve) => answers.push(resolve)));
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  roots.push(root);
  const properties = [
    { name: "company", label: "Company" },
    { name: "plan", label: "Plan" },
  ];
  await act(async () => root.render(h(UserColumnsMenu, { projectSlug: "acme", columns: [], properties })));
  await act(async () => document.querySelector("button")!.click());
  const item = (label: string) => [...document.querySelectorAll('[role="menuitemcheckbox"]')].find((el) => el.textContent === label) as HTMLElement;
  await act(async () => {
    item("Company").click();
    item("Plan").click();
  });
  // The second waits for the first.
  expect(update).toHaveBeenCalledTimes(1);
  await act(async () => answers.shift()!());
  expect(update).toHaveBeenCalledTimes(2);
  await act(async () => answers.shift()!());
  expect(update.mock.lastCall![0]).toEqual({ project: "acme", userColumns: ["company", "plan"] });
});

const menu = async (columns: string[], properties = ["company", "plan", "mrr"]) => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  roots.push(root);
  const render = (now: string[]) =>
    act(async () => root.render(h(UserColumnsMenu, { projectSlug: "acme", columns: now, properties: properties.map((name) => ({ name, label: name })) })));
  await render(columns);
  await act(async () => document.querySelector("button")!.click());
  return render;
};
const tick = (label: string) => act(async () => ([...document.querySelectorAll('[role="menuitemcheckbox"]')].find((el) => el.textContent === label) as HTMLElement).click());
const refused = () => Promise.reject(new Error("Failed to fetch"));

test("a save that fails goes back to what's saved: the next tick doesn't send the refused column", async () => {
  update.mockImplementationOnce(refused).mockResolvedValue({});
  await menu([]);
  await tick("company");
  await tick("plan");
  expect(update.mock.lastCall![0]).toEqual({ project: "acme", userColumns: ["plan"] });
});

test("a save queued behind one that fails doesn't save the refused column", async () => {
  let fail!: () => void;
  update.mockImplementationOnce(() => new Promise((_, reject) => (fail = () => reject(new Error("Failed to fetch"))))).mockResolvedValue({});
  await menu([]);
  await act(async () => {
    ([...document.querySelectorAll('[role="menuitemcheckbox"]')].find((el) => el.textContent === "company") as HTMLElement).click();
    ([...document.querySelectorAll('[role="menuitemcheckbox"]')].find((el) => el.textContent === "plan") as HTMLElement).click();
  });
  await act(async () => fail());
  expect(update).toHaveBeenCalledTimes(2);
  expect(update.mock.lastCall![0]).toEqual({ project: "acme", userColumns: [] });
});

test("a new read (someone else's change) is what the next tick goes from", async () => {
  update.mockResolvedValue({});
  const render = await menu([]);
  await render(["mrr"]);
  await tick("plan");
  expect(update.mock.lastCall![0]).toEqual({ project: "acme", userColumns: ["mrr", "plan"] });
});

test("a failed save goes back to what the server took last: a save it took before stays, and one queued behind keeps it", async () => {
  const answers: { resolve: () => void; reject: () => void }[] = [];
  update.mockImplementation(() => new Promise<void>((resolve, reject) => answers.push({ resolve, reject: () => reject(new Error("Failed to fetch")) })));
  await menu([]);
  const item = (label: string) => [...document.querySelectorAll('[role="menuitemcheckbox"]')].find((el) => el.textContent === label) as HTMLElement;
  // The first save (company) goes; plan and mrr are ticked while it's on its way.
  await act(async () => item("company").click());
  await act(async () => {
    item("plan").click();
    item("mrr").click();
  });
  // The first takes company; the second (all three) fails; the third, queued behind it, goes from what the server took.
  await act(async () => answers.shift()!.resolve());
  await act(async () => answers.shift()!.reject());
  await act(async () => answers.shift()!.resolve());
  expect(update.mock.calls.map(([input]) => input.userColumns)).toEqual([["company"], ["company", "plan", "mrr"], ["company"]]);
});

test("the first save's read landing while a second tick still saves keeps that tick's mark", async () => {
  const answers: (() => void)[] = [];
  update.mockImplementation(() => new Promise<void>((resolve) => answers.push(resolve)));
  const render = await menu([]);
  const checked = (label: string) => ([...document.querySelectorAll('[role="menuitemcheckbox"]')].find((el) => el.textContent === label) as HTMLElement).getAttribute("aria-checked");
  await tick("company");
  await tick("plan");
  // The first save answers, and its refresh's read (company only) lands while plan's save is still on its way.
  await act(async () => answers.shift()!());
  await render(["company"]);
  expect([checked("company"), checked("plan")]).toEqual(["true", "true"]);
  await act(async () => answers.shift()!());
  await render(["company", "plan"]);
  expect([checked("company"), checked("plan")]).toEqual(["true", "true"]);
});
