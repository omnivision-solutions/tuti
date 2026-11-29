import { test } from "@playwright/test";

/**
 * The team's own website (the site fake, see global-setup.ts): its origin, and making it forward a path to a portal. One
 * per journey (and per repeat and retry), so journeys side by side don't replace each other's forwards.
 */
export const siteUrl = () => {
  const { testId, repeatEachIndex, retry } = test.info();
  return `http://site-${testId}-${repeatEachIndex}-${retry}.localhost:${new URL(process.env.E2E_SITE_URL!).port}`;
};

export async function forwardToPortal(path: string, portal: string) {
  const response = await fetch(`${siteUrl()}/_fake/forward`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path, target: portal }),
  });
  if (!response.ok) {
    throw new Error(`Couldn't make the site forward ${path} (${response.status})`);
  }
}

/** Makes the site answer `path` with `body` (200, text/plain); null: its own 404. */
export async function siteAnswers(path: string, body: string | null) {
  const response = await fetch(`${siteUrl()}/_fake/answer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path, body }),
  });
  if (!response.ok) {
    throw new Error(`Couldn't make the site answer ${path} (${response.status})`);
  }
}
