// @ts-check
import globals from "globals";

/** @satisfies {import("eslint").Linter.Config} */
const backend = {
  name: "astra/backend",
  languageOptions: { globals: globals.nodeBuiltin },
  rules: {
    "no-console": "warn",
    "no-restricted-globals": ["error", "window", "document", "localStorage"],
  },
};

export default backend;
