// @ts-check
import { builtinModules } from "node:module";
import { defineConfig } from "eslint/config";
import vue from "eslint-plugin-vue";
import globals from "globals";
import tseslint from "typescript-eslint";
import vueParser from "vue-eslint-parser";

export default defineConfig(
  {
    name: "astra/browser",
    languageOptions: { globals: globals.browser },
    rules: {
      "no-alert": "error",
      "no-console": ["warn", { allow: ["warn", "error"] }],
    },
  },
  {
    name: "astra/browser-imports",
    files: ["**/src/**/*.{ts,vue}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            ...builtinModules,
            "electron",
            "@astra-conductor/core",
            "@astra-conductor/credentials",
          ],
          patterns: [
            "node:*",
            "electron/*",
            "@astra-conductor/core/*",
            "@astra-conductor/credentials/*",
          ],
        },
      ],
    },
  },
  {
    name: "astra/vue",
    files: ["**/*.vue"],
    extends: [vue.configs["flat/recommended"]],
    languageOptions: {
      parser: vueParser,
      parserOptions: { parser: tseslint.parser },
    },
    rules: {
      "vue/no-mutating-props": "error",
      "vue/no-side-effects-in-computed-properties": "error",
      "vue/no-use-v-if-with-v-for": "error",
      "vue/require-v-for-key": "error",
      "vue/no-dupe-keys": "error",
      "vue/valid-v-model": "error",
      "vue/this-in-template": ["error", "never"],
      "vue/no-unused-components": "warn",
      "vue/no-unused-vars": "warn",
      "vue/no-unused-refs": "warn",
      "vue/no-v-html": "warn",
      "vue/multi-word-component-names": "off",
    },
  },
);
