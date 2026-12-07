import { expect, test } from "vitest";

const { default: Moved } = await import("./page");

/** Where the page redirects to and how (Next.js's redirect error: 308 is for good). */
async function redirected(): Promise<[string, string]> {
  const error = await Moved({ params: Promise.resolve({ project: "acme" }), searchParams: Promise.resolve({}) }).catch((thrown: { digest?: string }) => thrown);
  const [, , url, status] = String((error as { digest?: string }).digest).split(";");
  return [url!, status!];
}

test("Settings → AI models' old address opens Tuti AI › General's AI level for good", async () => {
  expect(await redirected()).toEqual(["/app/acme/settings/tuti-ai#level", "308"]);
});
