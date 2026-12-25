// ESLint flat config for ReviewBuddy's TypeScript and React sources.

import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["out/**", "dist/**", "release/**", "node_modules/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx,mjs}"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    // The CLI, MCP server and daemon run core/ without Electron, and core/ imports shared/.
    files: ["src/core/**/*.ts", "src/shared/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["electron", "electron/*"], message: "This code also runs without Electron." },
            { group: ["**/app/*"], message: "Only src/app/ may depend on the Electron app." },
          ],
        },
      ],
      // The rule above does not see import().
      "no-restricted-syntax": [
        "error",
        {
          selector: "ImportExpression > Literal[value=/^electron$|^electron\\u002F|\\u002Fapp\\u002F/]",
          message: "This code must not load Electron or src/app/.",
        },
      ],
    },
  },
  {
    files: ["src/renderer/**/*.tsx", "src/renderer/**/*.ts"],
    plugins: { "react-hooks": reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
);
