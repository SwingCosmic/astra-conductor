// @ts-check
import { defineConfig } from "eslint/config";
import prettier from "eslint-config-prettier/flat";
import base from "../../eslint/base.js";
import test from "../../eslint/test.js";

export default defineConfig(
  base,
  {
    files: ["src/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", "electron", "vue", "hono"],
    },
  },
  test,
  prettier,
);
