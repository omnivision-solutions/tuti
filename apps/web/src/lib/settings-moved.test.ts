import { expect, test } from "vitest";

import Address from "@/app/app/(workspace)/[project]/settings/(admin)/domain/page";
import CodeChanges from "@/app/app/(workspace)/[project]/settings/(admin)/autopilot/page";
import Tuning from "@/app/app/(workspace)/[project]/settings/(admin)/autopilot/tuning/page";
import McpApi from "@/app/app/(workspace)/[project]/settings/(admin)/developers/page";
import ImportExport from "@/app/app/(workspace)/[project]/settings/(admin)/import/page";
import CodeChangesScreen from "@/app/app/(workspace)/[project]/autopilot/[[...path]]/page";

/** Where an old address sends the browser and how (Next.js's redirect error: 308 is for good). */
async function redirected(page: (props: never) => Promise<never>, searchParams: Record<string, string | string[]> = {}, path?: string[]) {
  const props = { params: Promise.resolve({ project: "acme", path }), searchParams: Promise.resolve(searchParams) } as never;
  const error = (await page(props).catch((thrown: unknown) => thrown)) as { digest?: string };
  const [, , url, status] = String(error.digest).split(";");
  return [url, status];
}

test("Settings' renamed pages: each old address opens its new one for good, its query kept", async () => {
  expect(await redirected(Address)).toEqual(["/app/acme/settings/address", "308"]);
  expect(await redirected(CodeChanges)).toEqual(["/app/acme/settings/code-changes", "308"]);
  expect(await redirected(Tuning)).toEqual(["/app/acme/settings/code-changes/tuning", "308"]);
  expect(await redirected(McpApi)).toEqual(["/app/acme/settings/mcp-api", "308"]);
  expect(await redirected(ImportExport)).toEqual(["/app/acme/settings/import-export", "308"]);
  // A DNS provider returning to the page, or Broken links' "Add redirect" sent before the rename.
  expect(await redirected(Address, { dns: "added", redirect: "/docs/a b", tag: ["x", "y"] })).toEqual(["/app/acme/settings/address?dns=added&redirect=%2Fdocs%2Fa+b&tag=x&tag=y", "308"]);
});

test("Autopilot is Code changes: each old address opens its new one for good, its query kept", async () => {
  const at = (path?: string[], searchParams: Record<string, string> = {}) => redirected(CodeChangesScreen, searchParams, path);
  expect(await at()).toEqual(["/app/acme/code-changes", "308"]);
  // Its emails' links: the options' `?emails`, an update's review, a button's one click (`act`, its token kept).
  expect(await at(undefined, { emails: "" })).toEqual(["/app/acme/code-changes?emails=", "308"]);
  expect(await at(["feedback", "p1"])).toEqual(["/app/acme/code-changes/feedback/p1", "308"]);
  expect(await at(["c1", "act"], { token: "a.b" })).toEqual(["/app/acme/code-changes/c1/act?token=a.b", "308"]);
});
