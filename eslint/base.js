// @ts-check
import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores(["**/dist/**", "**/out/**", "**/release/**", "**/coverage/**"]),
  {
    name: "astra/base",
    files: ["**/*.{js,mjs,cjs,ts,vue}"],
    extends: [js.configs.recommended],
    rules: {
      "no-var": "error",
      "no-unused-vars": "warn",
      "no-unused-private-class-members": "warn",
      "no-empty": "warn",
      "no-empty-function": "warn",
      "no-empty-static-block": "warn",
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-nested-ternary": "warn",
      complexity: ["warn", 15],
    },
  },
  {
    name: "astra/typescript",
    files: ["**/*.{ts,vue}"],
    extends: [tseslint.configs.recommended],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": "warn",
      "no-empty-function": "off",
      "@typescript-eslint/no-empty-function": "warn",
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/consistent-type-imports": "warn",
    },
  },
  {
    name: "astra/common-overrides",
    files: ["**/*.{js,mjs,cjs,ts,vue}"],
    rules: { "prefer-const": "warn" },
  },
);
