import { afterEach, expect, test, vi } from "vitest";

import { GET } from "./route";

afterEach(() => vi.unstubAllEnvs());

test("a browser's copy past its hour still runs at once, for a day, while the new one is read behind it", async () => {
  vi.stubEnv("APP_URL", "https://app.tuti.example");
  vi.stubEnv("PORTAL_URL_TEMPLATE", "https://{project}.tuti.example");
  const response = GET();
  expect(response.headers.get("cache-control")).toBe("public, max-age=3600, stale-while-revalidate=86400");
  expect(await response.text()).toContain('"https://{project}.tuti.example"');
});
