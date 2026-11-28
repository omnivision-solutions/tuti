// @vitest-environment happy-dom
import { act, createElement as h, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const mutate = () => vi.fn(async () => ({}));
// One client for the page, as the provider's.
const client = {
  collections: { create: { mutate: mutate() }, update: { mutate: mutate() }, updateTranslation: { mutate: mutate() } },
  tabs: { update: { mutate: mutate() }, updateTranslation: { mutate: mutate() } },
  boards: { updateTranslation: { mutate: mutate() } },
};
const refresh = vi.fn();
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const { useDocsSaves } = await import("./docs-saves");

let saves!: ReturnType<typeof useDocsSaves>;
function Page() {
  const hooked = useDocsSaves("acme");
  useEffect(() => {
    saves = hooked;
  });
  return null;
}

beforeEach(async () => {
  vi.clearAllMocks();
  await act(async () => createRoot(document.body.appendChild(document.createElement("div"))).render(h(Page)));
});
afterEach(() => document.body.replaceChildren());

const form = (fields: Record<string, string | string[]>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) for (const one of [value].flat()) data.append(key, one);
  return data;
};

test("a collection's and a tab's forms send only the fields they have; saved, the page is refreshed", async () => {
  // Who can read it alone: its details stay as they are.
  expect(await saves.saveCollection("billing", form({ access: "groups", groups: ["beta", "staff"] }))).toEqual({});
  expect(client.collections.update.mutate).toHaveBeenCalledWith({ project: "acme", slug: "billing", access: "groups", groups: ["beta", "staff"], name: undefined, description: undefined, icon: undefined, parent: undefined });
  // New, in a tab (no parent): an empty icon is none.
  await saves.saveCollection(null, form({ name: "Billing", tab: "guides", icon: "" }));
  expect(client.collections.create.mutate).toHaveBeenCalledWith({ project: "acme", name: "Billing", description: undefined, icon: null, parent: null, tab: "guides" });
  // A tab's settings: its landing page only with "page".
  await saves.saveTab("guides", form({ name: "Guides", landing: "first", landingPage: "intro" }));
  expect(client.tabs.update.mutate).toHaveBeenCalledWith({ project: "acme", slug: "guides", name: "Guides", landing: "first", landingPage: undefined });
  expect(refresh).toHaveBeenCalledTimes(3);
});

test("a label's translation goes to its kind's operation: the team's own name, or kept up to date by AI without one", async () => {
  await saves.saveTranslation("collection", "billing", "de", { keepUpToDate: false, name: "Abrechnung", description: "Pläne." });
  expect(client.collections.updateTranslation.mutate).toHaveBeenCalledWith({ project: "acme", slug: "billing", language: "de", keepUpToDate: false, name: "Abrechnung", description: "Pläne." });
  await saves.saveTranslation("tab", "guides", "de", { keepUpToDate: false, name: "Anleitungen" });
  expect(client.tabs.updateTranslation.mutate).toHaveBeenCalledWith({ project: "acme", slug: "guides", language: "de", keepUpToDate: false, name: "Anleitungen" });
  await saves.saveTranslation("board", "ideas", "de", { keepUpToDate: true, name: "Ideen", description: "" });
  expect(client.boards.updateTranslation.mutate).toHaveBeenCalledWith({ project: "acme", slug: "ideas", language: "de", keepUpToDate: true });
});
