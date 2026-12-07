import { expect, test, vi } from "vitest";

import Access from "@/app/app/(workspace)/[project]/settings/(admin)/access/page";
import ArticlePage from "@/app/app/(workspace)/[project]/settings/(admin)/(help-center)/content-actions/page";
import DocsHome from "@/app/app/(workspace)/[project]/settings/(admin)/(help-center)/docs-home/page";
import Address from "@/app/app/(workspace)/[project]/settings/(admin)/domain/page";
import AddressNow from "@/app/app/(workspace)/[project]/settings/(admin)/address/page";
import CustomizeRedirects from "@/app/app/(workspace)/[project]/customize/redirects/page";
import CodeChanges from "@/app/app/(workspace)/[project]/settings/(admin)/autopilot/page";
import Tuning from "@/app/app/(workspace)/[project]/settings/(admin)/autopilot/tuning/page";
import McpApi from "@/app/app/(workspace)/[project]/settings/(admin)/developers/page";
import CustomCode from "@/app/app/(workspace)/[project]/settings/(admin)/custom-code/page";
import Groups from "@/app/app/(workspace)/[project]/settings/(admin)/groups/page";
import ImportExport from "@/app/app/(workspace)/[project]/settings/(admin)/import/page";
import Properties from "@/app/app/(workspace)/[project]/settings/(admin)/properties/page";
import Seo from "@/app/app/(workspace)/[project]/settings/(admin)/seo/page";
import Sso from "@/app/app/(workspace)/[project]/settings/(admin)/sso/page";

// Help center on or off, as the test says (Old addresses are on Address while it's off). Address's page reads the
// portal's address when it loads, though it redirects first.
const shell = vi.hoisted(() => {
  process.env.APP_URL ??= "https://tuti.example";
  process.env.PORTAL_URL_TEMPLATE ??= "https://{project}.tuti.example";
  return { productsOff: [] as string[] };
});
vi.mock("@/lib/product-sections", () => ({ projectShell: async () => shell }));

/** Where an old address sends the browser and how (Next.js's redirect error: 308 is for good). */
async function redirected(page: (props: never) => Promise<unknown>, searchParams: Record<string, string | string[]> = {}) {
  const props = { params: Promise.resolve({ project: "acme" }), searchParams: Promise.resolve(searchParams) } as never;
  const error = (await page(props).catch((thrown: unknown) => thrown)) as { digest?: string };
  const [, , url, status] = String(error.digest).split(";");
  return [url, status];
}

test("Settings' renamed and merged pages: each old address opens its new one (a merged page's card there) for good, its query kept", async () => {
  expect(await redirected(Address)).toEqual(["/app/acme/settings/address", "308"]);
  expect(await redirected(CodeChanges)).toEqual(["/app/acme/settings/code-changes", "308"]);
  expect(await redirected(Tuning)).toEqual(["/app/acme/settings/code-changes/tuning", "308"]);
  expect(await redirected(McpApi)).toEqual(["/app/acme/settings/mcp-api", "308"]);
  expect(await redirected(ImportExport)).toEqual(["/app/acme/settings/import-export", "308"]);
  // Merged into Branding: its card there.
  expect(await redirected(Seo, { tab: "x" })).toEqual(["/app/acme/settings/branding?tab=x#search-sharing", "308"]);
  expect(await redirected(CustomCode)).toEqual(["/app/acme/settings/branding#custom-code", "308"]);
  // Merged into Access & sign-in: each opens at its card, after the query.
  expect(await redirected(Access)).toEqual(["/app/acme/settings/access-sign-in#access", "308"]);
  expect(await redirected(Sso, { from: "docs" })).toEqual(["/app/acme/settings/access-sign-in?from=docs#sso", "308"]);
  // Merged into User data: each opens at its card, after the query.
  expect(await redirected(Properties)).toEqual(["/app/acme/settings/user-data#properties", "308"]);
  expect(await redirected(Groups, { from: "docs" })).toEqual(["/app/acme/settings/user-data?from=docs#groups", "308"]);
  // Merged into Help center: each opens at its card.
  expect(await redirected(DocsHome)).toEqual(["/app/acme/settings/help-center#home", "308"]);
  expect(await redirected(ArticlePage, { from: "docs" })).toEqual(["/app/acme/settings/help-center?from=docs#article-page", "308"]);
  // A DNS provider returning to the page, or Broken links' "Add redirect" sent before the rename.
  expect(await redirected(Address, { dns: "added", redirect: "/docs/a b", tag: ["x", "y"] })).toEqual(["/app/acme/settings/address?dns=added&redirect=%2Fdocs%2Fa+b&tag=x&tag=y", "308"]);
});

test("Old addresses' old Customize link goes where Help center's switch says, for now only (307), so a browser doesn't keep one", async () => {
  shell.productsOff = [];
  expect(await redirected(CustomizeRedirects)).toEqual(["/app/acme/settings/help-center#redirects", "307"]);
  shell.productsOff = ["HELP_CENTER"];
  expect(await redirected(CustomizeRedirects)).toEqual(["/app/acme/settings/address#redirects", "307"]);
  // Address's old `?redirect=` links, sent on while Help center is on.
  shell.productsOff = [];
  expect(await redirected(AddressNow, { redirect: "/help/a" })).toEqual(["/app/acme/settings/help-center?redirect=%2Fhelp%2Fa#redirects", "307"]);
});
