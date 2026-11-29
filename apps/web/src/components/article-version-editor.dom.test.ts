// @vitest-environment happy-dom
import { TRPCClientError } from "@trpc/client";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const keep = vi.fn();
const client = { articles: { keepTranslationUpToDate: { mutate: keep } } };
const refresh = vi.fn();
const router = { refresh, push: vi.fn() };
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
// The version editor itself: what it's given (its saves) is what's tested.
type Given = { keep: (on: boolean, version: string) => Promise<object> };
let given!: Given;
vi.mock("@/components/changelog-languages", () => ({
  ChangelogVersionEditor: (props: Given) => {
    given = props;
    return null;
  },
}));

const { ArticleVersionEditor } = await import("./article-version-editor");
const { InOrderProvider } = await import("./trpc");

beforeEach(async () => {
  vi.clearAllMocks();
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const props = { projectSlug: "acme", articleSlug: "billing", language: "de", sections: ["Gone\u001f0"], readVersion: "v1", ai: true, behind: { count: 1, changes: null }, formKey: "k" };
  await act(async () => root.render(h(InOrderProvider, null, h(ArticleVersionEditor, props as never))));
});
afterEach(() => document.body.replaceChildren());

const refused = (message: string, code: string) => new TRPCClientError(message, { result: { error: { message, code: -32600, data: { code, httpStatus: 409 } } } });

test("Keep up to date refused because the version changed meanwhile says so (changed), for the editor to read again or keep what's typed", async () => {
  keep.mockRejectedValueOnce(refused("It changed since you opened it.", "changed"));
  expect(await given.keep(true, "v1")).toEqual({ error: "It changed since you opened it.", changed: true });
  keep.mockRejectedValueOnce(refused("Turned off for this project.", "forbidden"));
  expect(await given.keep(true, "v1")).toEqual({ error: "Turned off for this project." });
  expect(refresh).not.toHaveBeenCalled();
});
