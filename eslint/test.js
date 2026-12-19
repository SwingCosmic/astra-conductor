// @ts-check
/** @satisfies {import("eslint").Linter.Config} */
const test = {
  name: "astra/test",
  files: ["**/test/**/*.{js,mjs,ts,vue}"],
  rules: {
    "no-console": "off",
    "no-nested-ternary": "off",
    complexity: "off",
  },
};

export default test;
