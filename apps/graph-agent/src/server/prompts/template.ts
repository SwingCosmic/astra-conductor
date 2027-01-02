import type { ChatEnvironmentSnapshot } from "@astra-conductor/contract/graph-agent";

export type PromptVariables = ChatEnvironmentSnapshot & {
  endpointLabel: string;
  supportsMultiMessage: boolean;
  noLocalTools: boolean;
  serverToolNames: readonly string[];
  hasServerManagedSearch: boolean;
  webReader?: string;
  tempDirectoryAlias?: string;
};

type Variable = keyof PromptVariables;
const variables: Record<Variable, "value" | "list"> = {
  localTime: "value",
  timeZone: "value",
  platform: "value",
  arch: "value",
  hostRuntime: "value",
  mode: "value",
  securityPolicy: "value",
  providerId: "value",
  offeringId: "value",
  modelId: "value",
  protocol: "value",
  contextWindow: "value",
  maxOutputTokens: "value",
  endpointLabel: "value",
  supportsMultiMessage: "value",
  noLocalTools: "value",
  serverToolNames: "list",
  hasServerManagedSearch: "value",
  webReader: "value",
  tempDirectoryAlias: "value",
};

type Node =
  | string
  | { type: "value"; key: Variable | "this" }
  | { type: "if" | "each"; key: Variable; children: Node[] };

export interface TemplateDeclaration {
  requiredVars: Variable[];
  optionalVars?: Variable[];
  interpolate?: boolean;
}

export function parseTemplate(source: string, unit: TemplateDeclaration): Node[] {
  const names = [...unit.requiredVars, ...(unit.optionalVars ?? [])];
  const declared = new Set(names);
  if (
    names.length !== declared.size ||
    names.some(name => !Object.hasOwn(variables, name))
  )
    throw new Error("变量声明无效");
  if (unit.interpolate === false) return [source];

  const root: Node[] = [];
  const stack = [{ type: "root", children: root }];
  const used = new Set<string>();
  for (const token of source.split(/(\{\{[^{}]*\}\})/u)) {
    if (!token) continue;
    const parent = stack.at(-1)!;
    if (!token.startsWith("{{") || !token.endsWith("}}")) {
      if (token.includes("{{") || token.includes("}}")) throw new Error("模板标记未闭合");
      parent.children.push(token);
      continue;
    }
    const tag = token.slice(2, -2).trim();
    if (tag === "/if" || tag === "/each") {
      if (stack.pop()?.type !== tag.slice(1)) throw new Error("模板段落不匹配");
      continue;
    }
    if (tag === "this" && stack.some(frame => frame.type === "each")) {
      parent.children.push({ type: "value", key: "this" });
      continue;
    }
    const match = /^(?:#(if|each)\s+)?([a-zA-Z]\w*)$/.exec(tag);
    const key = match?.[2] as Variable;
    if (!match || !declared.has(key)) throw new Error("模板变量未声明或语法无效");
    used.add(key);
    const type = match[1];
    if ((type === "each") !== (variables[key] === "list"))
      throw new Error("模板变量类型错误");
    if (type === "if" || type === "each") {
      const block: Node = { type, key, children: [] };
      parent.children.push(block);
      stack.push(block);
    } else parent.children.push({ type: "value", key });
  }
  if (stack.length !== 1) throw new Error("模板段落未闭合");
  if (names.some(name => !used.has(name))) throw new Error("声明的变量未被使用");
  return root;
}

function data(value: unknown) {
  return String(value ?? "")
    .replace(/\p{Cc}/gu, " ")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

// Only the parsed template is visited. Substituted values never enter the parser.
export function renderTemplate(nodes: readonly Node[], vars: PromptVariables): string {
  function visit(children: readonly Node[], item?: string): string {
    let result = "";
    for (const node of children) {
      if (typeof node === "string") result += node;
      else if (node.type === "value")
        result += data(node.key === "this" ? item : vars[node.key]);
      else if (node.type === "if") {
        if (vars[node.key]) result += visit(node.children, item);
      } else {
        const list = vars[node.key];
        if (Array.isArray(list))
          for (const entry of list) result += visit(node.children, entry);
      }
    }
    return result;
  }
  return visit(nodes).trim();
}
