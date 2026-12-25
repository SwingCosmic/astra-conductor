// 在 GraphAgent 目录运行 node scripts/refresh-presets-manifest.mjs [--check]。
// 两类分片各自保留修订和摘要口径。先校验全部输入，再写入有变化的清单。
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../resources/presets/", import.meta.url));
const checkOnly = process.argv.includes("--check");
const chatProtocols = new Set([
  "openai-chat",
  "openai-responses",
  "anthropic-messages",
  "gemini-generate-content",
]);
const modelFields = ["presets", "families", "templates", "sources", "rateCards"];

function ensure(valid, field) {
  if (!valid) throw new Error(`预置字段无效或重复：${field}`);
}

function checkKeys(value, keys, path) {
  ensure(value && typeof value === "object" && !Array.isArray(value), path);
  for (const key of Object.keys(value)) ensure(keys.includes(key), `${path}.${key}`);
}

// 保持与 validateModelPack 一致的键序，参数分片也需要空的 presets 数组。
function modelShard(raw, path) {
  checkKeys(raw, modelFields, path);
  const contents = { presets: [] };
  for (const key of modelFields) {
    if (!Object.hasOwn(raw, key)) continue;
    ensure(Array.isArray(raw[key]), `${path}.${key}`);
    contents[key] = raw[key];
  }
  return contents;
}

function uniqueStrings(values, field, valid) {
  ensure(Array.isArray(values) && values.length > 0, field);
  ensure(new Set(values).size === values.length, field);
  ensure(
    values.every(v => typeof v === "string" && valid(v)),
    field,
  );
}

function providerShard(raw, path) {
  checkKeys(raw, ["providerId", "offeringId", "referenceUrls", "tools"], path);
  ensure(
    typeof raw.providerId === "string" &&
      typeof raw.offeringId === "string" &&
      path === `${raw.providerId}/${raw.offeringId}.json`,
    path,
  );
  uniqueStrings(raw.referenceUrls, path + ".referenceUrls", value => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  });
  ensure(Array.isArray(raw.tools) && raw.tools.length, path + ".tools");
  const names = new Set();
  for (const [index, tool] of raw.tools.entries()) {
    const field = `${path}.tools[${index}]`;
    checkKeys(
      tool,
      ["name", "standardName", "label", "protocols", "modelIds", "activation", "rules"],
      field,
    );
    ensure(
      typeof tool.name === "string" &&
        /^[^\s\p{Cc}]+$/u.test(tool.name) &&
        !names.has(tool.name),
      field + ".name",
    );
    names.add(tool.name);
    if (tool.standardName !== undefined) {
      ensure(
        typeof tool.standardName === "string" &&
          /^[a-z][a-z0-9_]*$/.test(tool.standardName),
        field + ".standardName",
      );
    }
    ensure(typeof tool.label === "string" && tool.label.trim(), field + ".label");
    ensure(["automatic", "declaration"].includes(tool.activation), field + ".activation");
    uniqueStrings(tool.protocols, field + ".protocols", p => chatProtocols.has(p));
    if (tool.modelIds !== undefined) {
      uniqueStrings(
        tool.modelIds,
        field + ".modelIds",
        id => id.length && id.trim() === id,
      );
    }
    if (tool.rules !== undefined) {
      ensure(
        Array.isArray(tool.rules) && tool.rules.length > 0 && tool.rules.length <= 64,
        field + ".rules",
      );
      const toolProtocols = new Set(tool.protocols);
      for (const [ruleIndex, rule] of tool.rules.entries()) {
        const ruleField = `${field}.rules[${ruleIndex}]`;
        checkKeys(
          rule,
          [
            "modelIds",
            "modelPatterns",
            "excludeModelIds",
            "excludeModelPatterns",
            "regions",
            "protocols",
            "notes",
          ],
          ruleField,
        );
        uniqueStrings(rule.protocols, ruleField + ".protocols", p =>
          toolProtocols.has(p),
        );
        for (const listKey of [
          "modelIds",
          "modelPatterns",
          "excludeModelIds",
          "excludeModelPatterns",
        ]) {
          if (rule[listKey] !== undefined) {
            uniqueStrings(
              rule[listKey],
              `${ruleField}.${listKey}`,
              v => v.length > 0 && v.trim() === v,
            );
          }
        }
        if (rule.regions !== undefined) {
          uniqueStrings(rule.regions, ruleField + ".regions", r =>
            /^[a-z0-9][a-z0-9-]{0,63}$/.test(r),
          );
        }
        if (rule.notes !== undefined) {
          ensure(
            typeof rule.notes === "string" &&
              rule.notes.trim().length > 0 &&
              rule.notes.length <= 256,
            ruleField + ".notes",
          );
        }
      }
    }
  }
  return raw;
}

function buildManifest(kind, schemaVersion, normalize) {
  const dir = join(root, kind);
  const manifest = join(dir, "manifest.json");
  const source = readFileSync(manifest, "utf8").replaceAll("\r\n", "\n");
  const previous = JSON.parse(source);
  ensure(previous.schemaVersion === schemaVersion, kind + ".schemaVersion");
  const { revision } = previous;
  ensure(
    typeof revision === "string" && revision.trim() && revision.length <= 128,
    kind + ".revision",
  );

  const paths = readdirSync(dir, { recursive: true })
    .map(path => path.replaceAll("\\", "/"))
    .filter(path => path.endsWith(".json") && path !== "manifest.json")
    .sort();
  ensure(paths.length > 0, kind + ".files");
  const files = paths.map(path => {
    ensure(/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\.json$/.test(path), path);
    if (kind === "model") ensure(/^(parameters|families)\//.test(path), path);
    const raw = JSON.parse(readFileSync(join(dir, path), "utf8"));
    const contents = normalize(raw, path);
    const sha256 = createHash("sha256").update(JSON.stringify(contents)).digest("hex");
    return { path, sha256 };
  });
  const next = JSON.stringify({ schemaVersion, revision, files }, null, 2) + "\n";
  return { kind, manifest, next, changed: next !== source, count: files.length };
}

const manifests = [
  buildManifest("model", 2, modelShard),
  buildManifest("provider", 1, providerShard),
];
for (const { kind, manifest, next, changed, count } of manifests) {
  if (!changed) process.stdout.write(`${kind} 清单一致（${count} 个分片）\n`);
  else if (checkOnly) {
    process.stderr.write(
      `${kind} 清单与数据分片不一致，请运行 node scripts/refresh-presets-manifest.mjs\n`,
    );
    process.exitCode = 1;
  } else {
    writeFileSync(manifest, next);
    process.stdout.write(`已更新 ${kind} 清单（${count} 个分片）\n`);
  }
}
