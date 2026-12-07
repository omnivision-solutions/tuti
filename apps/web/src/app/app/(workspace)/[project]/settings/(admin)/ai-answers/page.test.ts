import { expect, test } from "vitest";

const { default: Moved } = await import("./page");

/** Where the page redirects to and how (Next.js's redirect error: 308 is for good). */
async function redirected(query: Record<string, string> = {}): Promise<[string, string]> {
  const error = await Moved({ params: Promise.resolve({ project: "acme" }), searchParams: Promise.resolve(query) }).catch((thrown: { digest?: string }) => thrown);
  const [, , url, status] = String((error as { digest?: string }).digest).split(";");
  return [url!, status!];
}

test("Settings → AI answers' old address opens its card on Tuti AI › Answers for good", async () => {
  expect(await redirected()).toEqual(["/app/acme/settings/answers#writing", "308"]);
});
