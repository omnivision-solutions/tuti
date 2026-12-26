import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

import { tuti } from "./eslint-rules.mjs";

const nextLink = {
  name: "next/link",
  message: 'Import Link from "@/components/link": Next.js\'s prefetches every link in view, a render on the server each, for nothing a click can use.',
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["src/**/*.ts", "src/**/*.tsx"],
    ignores: ["src/components/link.tsx"],
    rules: { "no-restricted-imports": ["error", { paths: [nextLink] }] },
  },
  // Pages and layouts (src/app; components and server helpers a render calls are not checked): once a request closes, after() turns the rest of every render that called it
  // to its "after" phase, where headers() and cookies() throw (a reader who left as a page loaded: errors in the server's log).
  {
    files: ["src/app/**/*.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            nextLink,
            {
              name: "next/server",
              importNames: ["after"],
              message:
                "Not in renders: once the request closes, the rest of the render throws on headers() and cookies(). Start the task unawaited instead, `void task().catch((error) => log.error(…))`, as instrumentation.ts does.",
            },
          ],
        },
      ],
    },
  },
  // One way in (docs/plan.md): no server actions, and the database only behind the check.
  {
    files: ["src/**/*.ts", "src/**/*.tsx"],
    plugins: { tuti },
    rules: { "tuti/no-server-actions": "error", "tuti/server-boundary": "error" },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
