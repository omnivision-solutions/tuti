import { defineConfig } from "eslint/config";

import marketing from "./apps/marketing/eslint.config.mjs";
import mobile from "./apps/mobile/eslint.config.js";
import web from "./apps/web/eslint.config.mjs";

// So `pnpm exec eslint <files>` works from the root on any mix of files, each under its own app's rules (`pnpm lint` runs each app's own).
export default defineConfig([
  { basePath: "apps/web", extends: [web] },
  { basePath: "apps/marketing", extends: [marketing] },
  { basePath: "apps/mobile", extends: [mobile] },
]);
