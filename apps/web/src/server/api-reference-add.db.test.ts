import { expect, test } from "vitest";

import { POST as trpcPost } from "@/app/api/trpc/[trpc]/route";
import { appUrl } from "@/lib/hosts";
import { createProject, signUp } from "@/test/helpers";

import { createTab } from "./operations/docs";
import { call } from "./operations/run";

const SPEC = "openapi: 3.1.0\ninfo:\n  title: Acme\n  version: '1'\npaths:\n  /posts:\n    get:\n      summary: List posts\n";
const NOTHING_TO_SHOW = "openapi: 3.1.0\ninfo:\n  title: Acme\n  version: '1'\npaths: {}\n";

/**
 * "Add API reference" over /api/trpc: a refusal names the field its input check is about (data.field), for the dialog to
 * show the reason there; the spec's own refusals name none (the dialog shows them under the spec).
 */
test("over /api/trpc, a refused add names the field it's about: the name or the tab, or none for the spec", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  await call(createTab, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { name: "Guides" });
  const add = async (input: object) => {
    const response = await trpcPost(
      new Request(`${appUrl().origin}/api/trpc/apiReferences.create`, {
        method: "POST",
        headers: { host: appUrl().host, cookie: owner.cookie, "sec-fetch-site": "same-origin", "content-type": "application/json" },
        body: JSON.stringify({ json: { project: project.slug, ...input } }),
      }),
    );
    const body = (await response.json()) as { result?: { data: { json: { slug: string } } }; error?: { json: { message: string; data: { field?: string } } } };
    return body.error ? { message: body.error.json.message, field: body.error.json.data.field } : { slug: body.result!.data.json.slug };
  };
  expect(await add({ name: "  ", spec: SPEC })).toEqual({ message: "Name is required", field: "name" });
  expect(await add({ name: "n".repeat(81), spec: SPEC })).toEqual({ message: "Keep the name to 80 characters", field: "name" });
  // A tab deleted since the dialog opened.
  expect(await add({ name: "API", spec: SPEC, tab: "gone" })).toEqual({ message: "There's no tab “gone”", field: "tab" });
  expect(await add({ name: "API", spec: "hello there", tab: "guides" })).toEqual({ message: expect.any(String), field: undefined });
  expect(await add({ name: "API", spec: NOTHING_TO_SHOW })).toEqual({ message: "This spec has no operations to show.", field: undefined });
  // A spec with nothing to show is refused before its tab is looked for: the reason is the spec's.
  expect(await add({ name: "API", spec: NOTHING_TO_SHOW, tab: "gone" })).toEqual({ message: "This spec has no operations to show.", field: undefined });
  expect(await add({ name: "API", spec: SPEC, tab: "guides" })).toEqual({ slug: "api" });
});
