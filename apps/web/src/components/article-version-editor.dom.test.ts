// @vitest-environment happy-dom
import { TRPCClientError } from "@trpc/client";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const saveVersion = vi.fn();
const keep = vi.fn();
const update = vi.fn();
const client = { articles: { saveVersion: { mutate: saveVersion }, keepTranslationUpToDate: { mutate: keep }, updateTranslation: { mutate: update } } };
const refresh = vi.fn();
const router = { refresh, push: vi.fn() };
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
// The version editor itself: what it's given (its saves) is what's tested.
type Given = { save: (state: object, form: FormData) => Promise<object>; keep: (on: boolean, version: string) => Promise<object>; behind: { update: (() => Promise<object>) | null } };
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

test("Save sends the form (Publish, the sections to take) to articles.saveVersion, reads the page again, and answers its new version", async () => {
  saveVersion.mockResolvedValueOnce({ version: "v2" });
  const form = new FormData();
  form.set("title", "Bezahlen");
  form.set("content", '{"type":"doc","content":[]}');
  form.set("version", "v1");
  form.set("intent", "publish");
  form.append("take", "Billing\u001f0");
  expect(await given.save({}, form)).toEqual({ version: "v2" });
  expect(saveVersion).toHaveBeenCalledWith({ project: "acme", slug: "billing", language: "de", title: "Bezahlen", content: '{"type":"doc","content":[]}', version: "v1", publish: true, take: ["Billing\u001f0"] });
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("Keep up to date refused because the version changed meanwhile says so (changed), for the editor to read again or keep what's typed", async () => {
  keep.mockRejectedValueOnce(refused("It changed since you opened it.", "changed"));
  expect(await given.keep(true, "v1")).toEqual({ error: "It changed since you opened it.", changed: true });
  keep.mockRejectedValueOnce(refused("Turned off for this project.", "forbidden"));
  expect(await given.keep(true, "v1")).toEqual({ error: "Turned off for this project." });
  expect(refresh).not.toHaveBeenCalled();
});

test("Update those sections sends the sections shown, against the read they're from", async () => {
  update.mockResolvedValueOnce({});
  expect(await given.behind.update!()).toEqual({});
  expect(update).toHaveBeenCalledWith({ project: "acme", slug: "billing", language: "de", sections: ["Gone\u001f0"], version: "v1" });
  expect(refresh).toHaveBeenCalledTimes(1);
});
