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
