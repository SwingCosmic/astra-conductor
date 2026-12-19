// @ts-check
import { defineConfig, globalIgnores } from "eslint/config";
import prettier from "eslint-config-prettier/flat";
import backend from "./eslint/backend.js";
import base from "./eslint/base.js";

export default defineConfig(
  globalIgnores([
    "apps/**",
    "packages/**",
    "references/**",
    "prototypes/**",
    ".agents/**",
    ".tmp/**",
  ]),
  base,
  backend,
  prettier,
);
