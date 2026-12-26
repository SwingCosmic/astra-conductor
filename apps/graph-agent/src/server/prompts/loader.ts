import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AppError } from "@astra-conductor/core/internal";
import { isCondition, type PromptCondition } from "./condition.js";
import { parseTemplate, type TemplateDeclaration } from "./template.js";

export const promptDirectory = fileURLToPath(
  new URL("../../../resources/prompts/", import.meta.url),
);

const segments = ["stable", "task", "dynamic"] as const;
const kinds = [
  "host-policy",
  "mode-guidance",
  "capability-index",
  "tool-guidance",
  "environment",
] as const;
type Segment = (typeof segments)[number];

interface PromptUnit extends TemplateDeclaration {
  id: string;
  kind: (typeof kinds)[number];
  revision: string;
  segment: Segment;
  required: boolean;
  priority: number;
  templatePath: string;
  maxTokens: number;
  overridePolicy: "locked" | "append-only" | "replaceable";
  injectWhen?: PromptCondition;
  requiresTools?: string[];
}

interface ResolvedUnit extends PromptUnit {
  slotId: string;
  nodes: ReturnType<typeof parseTemplate>;
}

export interface PromptBundleRevision {
  readonly revision: string;
  readonly recipeId: "chat";
  readonly units: readonly ResolvedUnit[];
}

function check(valid: unknown, message: string): asserts valid {
  if (!valid) throw new Error(message);
}

function record(raw: unknown, keys: string[]): asserts raw is Record<string, unknown> {
  check(
    raw &&
      typeof raw === "object" &&
      !Array.isArray(raw) &&
      Object.keys(raw).every(k => keys.includes(k)),
    "资源结构或字段无效",
  );
}

const id = (v: unknown): v is string =>
  typeof v === "string" && /^[a-zA-Z0-9._-]{1,128}$/.test(v);
function strings(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(id) && new Set(v).size === v.length;
}

function checkUnit(unit: unknown): asserts unit is PromptUnit {
  record(unit, [
    "id",
    "kind",
    "revision",
    "segment",
    "required",
    "priority",
    "templatePath",
    "maxTokens",
    "overridePolicy",
    "injectWhen",
    "requiresTools",
    "interpolate",
    "requiredVars",
    "optionalVars",
  ]);
  check(
    id(unit.id) &&
      id(unit.revision) &&
      kinds.some(k => k === unit.kind) &&
      segments.some(s => s === unit.segment) &&
      typeof unit.required === "boolean" &&
      Number.isSafeInteger(unit.priority) &&
      typeof unit.maxTokens === "number" &&
      Number.isSafeInteger(unit.maxTokens) &&
      unit.maxTokens > 0 &&
      ["locked", "append-only", "replaceable"].some(p => p === unit.overridePolicy) &&
      typeof unit.templatePath === "string" &&
      /^templates\/[\w-]+\/[\w-]+\.md$/.test(unit.templatePath),
    "提示词单元声明无效",
  );
  check(
    strings(unit.requiredVars) &&
      (unit.optionalVars === undefined || strings(unit.optionalVars)) &&
      (unit.interpolate === undefined || typeof unit.interpolate === "boolean"),
    "模板变量声明无效",
  );
  check(
    (unit.injectWhen === undefined || isCondition(unit.injectWhen)) &&
      (unit.requiresTools === undefined || strings(unit.requiresTools)),
    "注入条件无效",
  );
  if (unit.required) {
    check(!unit.injectWhen && !unit.requiresTools, "必需单元不能有省略条件");
  }
  if (unit.kind === "host-policy") {
    check(
      unit.required && unit.segment === "stable" && unit.overridePolicy === "locked",
      "宿主规则必须锁定",
    );
  }
}

function assemble(files: ReadonlyMap<string, string>): ResolvedUnit[] {
  const registry: unknown = JSON.parse(files.get("registry.json")!);
  record(registry, ["schemaVersion", "units"]);
  check(registry.schemaVersion === 1 && Array.isArray(registry.units), "注册表无效");
  const units = new Map<string, Omit<ResolvedUnit, "slotId">>();
  for (const unit of registry.units) {
    checkUnit(unit);
    check(!units.has(unit.id), "单元 ID 重复");
    const source = files.get(unit.templatePath)?.trim();
    check(source, "未登记模板或模板为空");
    units.set(unit.id, { ...unit, nodes: parseTemplate(source, unit) });
  }
  const recipe: unknown = JSON.parse(files.get("recipes/chat.json")!);
  record(recipe, ["schemaVersion", "recipeId", "loopProfile", "slots"]);
  check(
    recipe.schemaVersion === "graph-agent/prompt-recipe/v1" &&
      recipe.recipeId === "chat" &&
      recipe.loopProfile === "chat" &&
      Array.isArray(recipe.slots),
    "Chat 配方无效",
  );
  const ordered: ResolvedUnit[] = [];
  const seen = new Set<string>();
  let position = 0;
  for (const slot of recipe.slots) {
    record(slot, ["slotId", "segment", "unitIds"]);
    check(
      id(slot.slotId) &&
        !seen.has(slot.slotId) &&
        strings(slot.unitIds) &&
        slot.unitIds.length,
      "配方槽位无效或重复",
    );
    seen.add(slot.slotId);
    const next = segments.findIndex(segment => segment === slot.segment);
    check(next >= position, "配方分段顺序无效");
    position = next;
    for (const unitId of slot.unitIds) {
      const unit = units.get(unitId);
      check(unit && unit.segment === slot.segment, "配方引用缺失、重复或分段不匹配");
      units.delete(unitId);
      ordered.push({ ...unit, slotId: slot.slotId });
    }
  }
  check(
    !units.size &&
      ordered[0]?.kind === "host-policy" &&
      ordered.some(u => u.kind === "mode-guidance" && u.required) &&
      ordered.some(u => u.kind === "environment" && u.required),
    "Chat 配方缺少必需单元或有未使用单元",
  );
  return ordered;
}

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function read(root: string, path: string) {
  return readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n");
}
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

// The build and the host validate the very same files and parsed units. Only the
// maintenance command can regenerate digests, never the running application.
export function inspectPromptBundle(
  root: string,
  mode: "load" | "check" | "refresh" = "load",
) {
  const manifest: unknown = JSON.parse(read(root, "manifest.json"));
  record(manifest, ["schemaVersion", "revision", "files"]);
  check(
    manifest.schemaVersion === 1 &&
      id(manifest.revision) &&
      Array.isArray(manifest.files),
    "提示词清单无效",
  );
  // Packaged hosts only need direct reads from ASAR. Check coverage at build time.
  const paths =
    mode === "load"
      ? manifest.files.map((entry: unknown) => {
          record(entry, ["path", "sha256"]);
          check(typeof entry.path === "string", "提示词文件路径无效");
          return entry.path;
        })
      : readdirSync(root, { recursive: true, encoding: "utf8" })
          .map(p => p.replaceAll("\\", "/"))
          .filter(p => p !== "manifest.json" && /\.(?:json|md)$/.test(p))
          .sort();
  const files = new Map<string, string>();
  const entries = paths.map(path => {
    check(
      !files.has(path) &&
        /^(registry\.json|recipes\/chat\.json|templates\/[\w-]+\/[\w-]+\.md)$/.test(path),
      "提示词文件路径无效",
    );
    const source = read(root, path);
    files.set(path, source);
    return { path, sha256: digest(source) };
  });
  if (mode !== "refresh") {
    check(manifest.files.length === entries.length, "提示词文件清单不一致");
    for (const [i, entry] of entries.entries()) {
      const expected: unknown = manifest.files[i];
      record(expected, ["path", "sha256"]);
      check(
        expected.path === entry.path && expected.sha256 === entry.sha256,
        "提示词文件摘要不符",
      );
    }
  }
  const bundle: PromptBundleRevision = freeze({
    revision: manifest.revision,
    recipeId: "chat",
    units: assemble(files),
  });
  return { bundle, manifest: { ...manifest, files: entries } };
}

export class PromptLoader {
  private readonly bundle?: PromptBundleRevision;

  constructor(root = promptDirectory) {
    try {
      this.bundle = inspectPromptBundle(root).bundle;
    } catch (error) {
      // Never include native file errors, paths, JSON fragments or template text.
      const reason =
        error instanceof SyntaxError
          ? "json"
          : error instanceof Error && "code" in error
            ? "read"
            : "integrity";
      console.warn("[GraphAgent] 提示词资源包不可用", reason);
    }
  }

  load(): PromptBundleRevision {
    if (!this.bundle)
      throw new AppError(
        "service-unavailable",
        "Chat 提示词资源缺失或校验失败，请检查应用资源后重启",
      );
    return this.bundle;
  }
}
