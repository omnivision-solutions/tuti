// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

vi.mock("@/components/trpc", () => ({ useTRPCClient: () => ({}), errorMessage: String }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const { ExportSettings } = await import("./export-settings");

async function card(mediaStorage: boolean) {
  const root = document.createElement("div");
  await act(async () => createRoot(root).render(h(ExportSettings, { projectSlug: "acme", latest: null, mediaStorage })));
  const button = [...root.querySelectorAll("button")].find((each) => each.textContent === "Export")!;
  return { text: root.textContent, disabled: button.getAttribute("aria-disabled") === "true" || button.disabled };
}

// The journeys' server has file storage: on one without it, Export would only ever be refused.
test("without file storage Export says so and is off; with it, it says what the zip holds", async () => {
  const without = await card(false);
  expect(without.text).toContain("Needs file storage, which isn't set up on this server.");
  expect(without.disabled).toBe(true);
  const withStorage = await card(true);
  expect(withStorage.text).toContain("Posts, articles, changelog, people and conversations, as a zip.");
  expect(withStorage.disabled).toBe(false);
});
