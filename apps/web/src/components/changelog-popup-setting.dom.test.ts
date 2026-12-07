// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

vi.mock("@/components/trpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/trpc")>()),
  useTRPCClient: () => ({ widget: { update: { mutate: async () => ({}) } } }),
}));
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => {} }) }));

const { ChangelogPopupSetting } = await import("./changelog-popup-setting");

afterEach(() => document.body.replaceChildren());

test("saved elsewhere (another tab), the switch follows what's saved, so this page's Save doesn't put it back", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const render = (popup: boolean) => act(async () => root.render(h(ChangelogPopupSetting, { projectSlug: "acme", popup })));
  await render(false);
  const field = box.querySelector<HTMLInputElement>("#changelog-popup")!;
  expect(field.checked).toBe(false);
  await render(true);
  expect(field.checked).toBe(true);
});
