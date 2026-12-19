// @ts-check
import { defineConfig } from "eslint/config";
import prettier from "eslint-config-prettier/flat";
import backend from "../../eslint/backend.js";
import base from "../../eslint/base.js";
import frontend from "../../eslint/frontend.js";
import test from "../../eslint/test.js";

export default defineConfig(
  base,
  {
    files: ["src/**/*.{ts,vue}", "test/**/*.ts"],
    ignores: ["src/theme/vite-plugin.ts"],
    extends: [frontend],
  },
  {
    files: ["*.config.{js,ts}", "src/theme/vite-plugin.ts"],
    extends: [backend],
  },
  test,
  prettier,
);
