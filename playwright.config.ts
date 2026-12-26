import { defineConfig, devices } from "@playwright/test";

import { APP_URL } from "./e2e/env";

export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/global-setup.ts",
  forbidOnly: Boolean(process.env.CI),
  // Journeys, not files, run side by side and split across CI's shards, so a long file doesn't hold one back.
  fullyParallel: true,
  reporter: [["list"], ["html", { open: "never" }]],
  // Every journey is traced and only a failed one's trace kept, so what a trace records costs all of them. Without its film strip (a frame of the
  // page several times a second); its DOM snapshots still show the page at each action.
  use: { baseURL: APP_URL, trace: { mode: "retain-on-failure", screenshots: false }, screenshot: "only-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
