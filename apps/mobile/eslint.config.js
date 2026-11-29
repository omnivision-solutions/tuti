const { defineConfig } = require("eslint/config");
const expoConfig = require("eslint-config-expo/flat");

module.exports = defineConfig([
  expoConfig,
  { ignores: ["dist/*", ".expo/*"] },
  {
    // The web app's router is for its types only (tsconfig.json's `@tuti/web-router` and `@/`): a value import would put the
    // web app's server code in the bundle.
    files: ["**/*.ts", "**/*.tsx"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        { patterns: [{ group: ["@tuti/web-router", "@/*"], allowTypeImports: true, message: "The web app is for its types only: use `import type`." }] },
      ],
    },
  },
]);
