// Run after tsc so maintenance, build checks and packaged hosts share one parser.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { inspectPromptBundle, promptDirectory } from "../dist/server/prompts/loader.js";

const check = process.argv.includes("--check");
const { manifest } = inspectPromptBundle(promptDirectory, check ? "check" : "refresh");
if (!check) {
  writeFileSync(
    join(promptDirectory, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
}
console.log(
  `Chat 提示词资源包 ${manifest.revision}（${manifest.files.length} 个文件）校验通过`,
);
