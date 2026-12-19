// @ts-check
import { defineConfig, globalIgnores } from "eslint/config";
import prettier from "eslint-config-prettier/flat";
import backend from "../../eslint/backend.js";
import base from "../../eslint/base.js";
import test from "../../eslint/test.js";

export default defineConfig(
  globalIgnores(["src/vendor/omniroute/**"]),
  base,
  backend,
  {
    files: ["src/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", "electron", "vue"],
    },
  },
  test,
  prettier,
);
