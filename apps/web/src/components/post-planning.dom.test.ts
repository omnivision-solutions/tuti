// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const update = vi.fn(async () => ({}));
// One client for the page, as the provider's.
const client = { posts: { update: { mutate: update } } };
const refresh = vi.fn();
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("sonner", () => ({ toast }));

const { PostOwnerSelect } = await import("./post-planning");

beforeEach(() => vi.clearAllMocks());
afterEach(() => document.body.replaceChildren());

const team = [
  { id: "u1", name: "Olive", email: "e2e-olive@example.com" },
  { id: "u2", name: "Bo", email: "e2e-bo@example.com" },
];

/** Opens the Owner select and picks `name`. */
async function pick(name: string) {
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Owner"]')!.click());
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent === name)!.click());
}

test("a post's owner goes to posts.update as the team member's email (as the API takes them), Nobody as null", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(h(PostOwnerSelect, { projectSlug: "acme", number: 12, ownerId: null, team })));
  await pick("Bo");
  expect(update).toHaveBeenLastCalledWith({ project: "acme", number: 12, owner: "e2e-bo@example.com" });
  expect(toast.success).toHaveBeenLastCalledWith("Owner: Bo");
  await act(async () => root.render(h(PostOwnerSelect, { projectSlug: "acme", number: 12, ownerId: "u2", team })));
  await pick("Nobody");
  expect(update).toHaveBeenLastCalledWith({ project: "acme", number: 12, owner: null });
  expect(refresh).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
});
