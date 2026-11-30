// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

vi.mock("@/components/trpc", () => ({ useTRPCClient: () => ({ changelog: { seen: { mutate: async () => ({}) } } }) }));
const router = { refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const { CHANGELOG_SEEN, ChangelogSeen } = await import("./changelog-seen");

// A refresh landing while a slow device still hydrates the page rendered it again, every tag in its head twice.
test("a visit marks the changelog seen and tells the header, without reading the page again", async () => {
  const told = vi.fn();
  window.addEventListener(CHANGELOG_SEEN, told);
  await act(async () => createRoot(document.createElement("div")).render(h(ChangelogSeen, { projectSlug: "acme", at: "2026-11-01T00:00:00.000Z", signedIn: true })));
  expect(told).toHaveBeenCalledTimes(1);
  expect(router.refresh).not.toHaveBeenCalled();
});
