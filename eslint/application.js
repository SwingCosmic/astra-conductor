// @ts-check
import { defineConfig, globalIgnores } from "eslint/config";
import prettier from "eslint-config-prettier/flat";
import globals from "globals";
import backend from "./backend.js";
import base from "./base.js";
import frontend from "./frontend.js";
import test from "./test.js";

export default defineConfig(
  globalIgnores(["renderer/**", "lib/**"]),
  base,
  {
    files: ["ui/src/**/*.{ts,vue}", "ui/test/**/*.ts"],
    extends: [frontend],
  },
  {
    files: [
      "src/**/*.ts",
      "test/**/*.{js,mjs,ts}",
      "scripts/**/*.mjs",
      "**/*.config.{js,ts}",
    ],
    extends: [backend],
  },
  test,
  {
    // Electron 冒烟测试会在渲染进程中执行页面脚本。
    files: ["test/**/*-smoke.{js,mjs}", "test/**/*-electron.mjs"],
    languageOptions: { globals: globals.browser },
    rules: { "no-restricted-globals": "off" },
  },
  prettier,
);
